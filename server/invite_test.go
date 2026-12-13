// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"errors"
	"net/http"
	"testing"

	"github.com/mattermost/mattermost-plugin-calls/server/enterprise"
	"github.com/mattermost/mattermost-plugin-calls/server/public"

	serverMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost-plugin-calls/server/interfaces"
	pluginMocks "github.com/mattermost/mattermost-plugin-calls/server/mocks/github.com/mattermost/mattermost/server/public/plugin"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"

	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

// newInviteTestPlugin returns a plugin with no store: the functions under test
// receive the call state directly.
func newInviteTestPlugin(t *testing.T) (*Plugin, *pluginMocks.MockAPI) {
	t.Helper()

	mockAPI := &pluginMocks.MockAPI{}
	mockMetrics := &serverMocks.MockMetrics{}
	mockMetrics.On("IncWebSocketEvent", "out", mock.AnythingOfType("string")).Maybe()
	mockLogs(mockAPI)

	p := &Plugin{
		MattermostPlugin: plugin.MattermostPlugin{API: mockAPI},
		metrics:          mockMetrics,
	}
	p.licenseChecker = enterprise.NewLicenseChecker(mockAPI)

	t.Cleanup(func() { mockAPI.AssertExpectations(t) })

	return p, mockAPI
}

func newInviteTestState(callID string, userIDs ...string) *callState {
	sessions := map[string]*public.CallSession{}
	for _, userID := range userIDs {
		id := model.NewId()
		sessions[id] = &public.CallSession{ID: id, UserID: userID}
	}
	return &callState{
		Call:     public.Call{ID: callID, StartAt: 45},
		sessions: sessions,
	}
}

func TestDedupe(t *testing.T) {
	a, b := model.NewId(), model.NewId()
	require.Equal(t, []string{a, b}, dedupe([]string{a, "", b, a, "not-an-id"}))
	require.Empty(t, dedupe(nil))
}

func TestInviteToChannelCall(t *testing.T) {
	channel := &model.Channel{Id: model.NewId(), TeamId: model.NewId(), Type: model.ChannelTypeOpen}
	requesterID := model.NewId()

	t.Run("existing member is only rung", func(t *testing.T) {
		p, mockAPI := newInviteTestPlugin(t)
		state := newInviteTestState(model.NewId(), requesterID)
		inviteeID := model.NewId()

		mockAPI.On("GetChannelMember", channel.Id, inviteeID).Return(&model.ChannelMember{}, nil).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallInvite, mock.MatchedBy(func(data map[string]any) bool {
			return data["inviter_id"] == requesterID && data["call_id"] == state.Call.ID
		}), mock.MatchedBy(func(b *model.WebsocketBroadcast) bool {
			return b.UserId == inviteeID
		})).Once()

		resp, err := p.inviteToChannelCall(requesterID, channel, state, []string{inviteeID}, &inviteResponse{ChannelID: channel.Id})
		require.NoError(t, err)
		require.Equal(t, []string{inviteeID}, resp.InvitedUserIDs)
		require.Empty(t, resp.AddedUserIDs)
	})

	t.Run("non member is added then rung", func(t *testing.T) {
		p, mockAPI := newInviteTestPlugin(t)
		state := newInviteTestState(model.NewId(), requesterID)
		inviteeID := model.NewId()

		mockAPI.On("GetChannelMember", channel.Id, inviteeID).
			Return(nil, &model.AppError{StatusCode: http.StatusNotFound}).Once()
		mockAPI.On("GetTeamMember", channel.TeamId, inviteeID).Return(&model.TeamMember{}, nil).Once()
		mockAPI.On("HasPermissionToChannel", requesterID, channel.Id, model.PermissionManagePublicChannelMembers).Return(true).Once()
		mockAPI.On("AddUserToChannel", channel.Id, inviteeID, requesterID).Return(&model.ChannelMember{}, nil).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallInvite, mock.Anything, mock.Anything).Once()

		resp, err := p.inviteToChannelCall(requesterID, channel, state, []string{inviteeID}, &inviteResponse{ChannelID: channel.Id})
		require.NoError(t, err)
		require.Equal(t, []string{inviteeID}, resp.AddedUserIDs)
	})

	t.Run("no permission to add members", func(t *testing.T) {
		p, mockAPI := newInviteTestPlugin(t)
		state := newInviteTestState(model.NewId(), requesterID)
		inviteeID := model.NewId()

		mockAPI.On("GetChannelMember", channel.Id, inviteeID).
			Return(nil, &model.AppError{StatusCode: http.StatusNotFound}).Once()
		mockAPI.On("GetTeamMember", channel.TeamId, inviteeID).Return(&model.TeamMember{}, nil).Once()
		mockAPI.On("HasPermissionToChannel", requesterID, channel.Id, model.PermissionManagePublicChannelMembers).Return(false).Once()

		_, err := p.inviteToChannelCall(requesterID, channel, state, []string{inviteeID}, &inviteResponse{})
		require.True(t, errors.Is(err, ErrNoPermissions))
	})

	t.Run("invitee not on the team", func(t *testing.T) {
		p, mockAPI := newInviteTestPlugin(t)
		state := newInviteTestState(model.NewId(), requesterID)
		inviteeID := model.NewId()

		mockAPI.On("GetChannelMember", channel.Id, inviteeID).
			Return(nil, &model.AppError{StatusCode: http.StatusNotFound}).Once()
		mockAPI.On("GetTeamMember", channel.TeamId, inviteeID).
			Return(nil, &model.AppError{StatusCode: http.StatusNotFound}).Once()

		_, err := p.inviteToChannelCall(requesterID, channel, state, []string{inviteeID}, &inviteResponse{})
		require.True(t, errors.Is(err, ErrInvalidInvitee))
	})
}

func TestInviteToGroupOrDirectCall(t *testing.T) {
	requesterID := model.NewId()
	otherID := model.NewId()
	dm := &model.Channel{Id: model.NewId(), Type: model.ChannelTypeDirect}
	dmMembers := []*model.User{{Id: requesterID}, {Id: otherID}}

	t.Run("member of the DM is only rung", func(t *testing.T) {
		p, mockAPI := newInviteTestPlugin(t)
		state := newInviteTestState(model.NewId(), requesterID)

		mockAPI.On("GetUsersInChannel", dm.Id, model.ChannelSortByUsername, 0, model.ChannelGroupMaxUsers+1).Return(dmMembers, nil).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallInvite, mock.Anything, mock.MatchedBy(func(b *model.WebsocketBroadcast) bool {
			return b.UserId == otherID
		})).Once()

		resp, err := p.inviteToGroupOrDirectCall(requesterID, dm, state, []string{otherID}, &inviteResponse{ChannelID: dm.Id})
		require.NoError(t, err)
		require.False(t, resp.Moved)
		require.Equal(t, dm.Id, resp.ChannelID)
	})

	t.Run("group calls not allowed", func(t *testing.T) {
		p, mockAPI := newInviteTestPlugin(t)
		state := newInviteTestState(model.NewId(), requesterID, otherID)

		cfg := &model.Config{}
		cfg.SetDefaults()
		mockAPI.On("GetUsersInChannel", dm.Id, model.ChannelSortByUsername, 0, model.ChannelGroupMaxUsers+1).Return(dmMembers, nil).Once()
		mockAPI.On("GetConfig").Return(cfg).Maybe()
		mockAPI.On("GetLicense").Return(nil).Maybe()

		_, err := p.inviteToGroupOrDirectCall(requesterID, dm, state, []string{model.NewId()}, &inviteResponse{})
		require.True(t, errors.Is(err, ErrNotAllowed))
	})

	t.Run("group message size limit", func(t *testing.T) {
		t.Setenv("MM_CALLS_GROUP_CALLS_ALLOWED", "true")
		p, mockAPI := newInviteTestPlugin(t)
		state := newInviteTestState(model.NewId(), requesterID, otherID)

		cfg := &model.Config{}
		cfg.SetDefaults()
		mockAPI.On("GetUsersInChannel", dm.Id, model.ChannelSortByUsername, 0, model.ChannelGroupMaxUsers+1).Return(dmMembers, nil).Once()
		mockAPI.On("GetConfig").Return(cfg).Maybe()
		mockAPI.On("GetLicense").Return(nil).Maybe()
		mockAPI.On("HasPermissionTo", requesterID, model.PermissionCreateGroupChannel).Return(true).Once()

		invitees := make([]string, model.ChannelGroupMaxUsers-1)
		for i := range invitees {
			invitees[i] = model.NewId()
		}

		_, err := p.inviteToGroupOrDirectCall(requesterID, dm, state, invitees, &inviteResponse{})
		require.True(t, errors.Is(err, ErrNotAllowed))
		require.Contains(t, err.Error(), "limited to 8 people")
	})
}

func TestSendPendingInvites(t *testing.T) {
	channelID := model.NewId()
	key := pendingInviteKeyPrefix + channelID
	call := &public.Call{ID: model.NewId(), StartAt: 45}

	t.Run("no pending invite", func(t *testing.T) {
		p, mockAPI := newInviteTestPlugin(t)
		mockAPI.On("KVGet", key).Return(nil, nil).Once()

		p.sendPendingInvites(channelID, call)
	})

	t.Run("pending invite is consumed and rings", func(t *testing.T) {
		p, mockAPI := newInviteTestPlugin(t)
		inviterID, inviteeID := model.NewId(), model.NewId()

		mockAPI.On("KVSetWithExpiry", key, mock.Anything, int64(pendingInviteTTLSecs)).Return(nil).Once()
		require.NoError(t, p.storePendingInvite(channelID, pendingInvite{InviterID: inviterID, UserIDs: []string{inviteeID}}))
		stored := mockAPI.Calls[len(mockAPI.Calls)-1].Arguments.Get(1).([]byte)

		mockAPI.On("KVGet", key).Return(stored, nil).Once()
		mockAPI.On("KVDelete", key).Return(nil).Once()
		mockAPI.On("PublishWebSocketEvent", wsEventCallInvite, mock.MatchedBy(func(data map[string]any) bool {
			return data["inviter_id"] == inviterID && data["channelID"] == channelID && data["call_id"] == call.ID
		}), mock.MatchedBy(func(b *model.WebsocketBroadcast) bool {
			return b.UserId == inviteeID
		})).Once()

		p.sendPendingInvites(channelID, call)
	})
}
