// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"

	"github.com/mattermost/mattermost-plugin-calls/server/public"

	"github.com/gorilla/mux"
	"github.com/mattermost/mattermost/server/public/model"
)

const (
	wsEventCallInvite = "call_invite"
	wsEventCallMoved  = "call_moved"

	// Pending invites are stored when a DM/GM call has to move to a new group
	// channel: the invitees can only be rung once the call exists there.
	pendingInviteKeyPrefix = "pending_invite_"
	pendingInviteTTLSecs   = 120

	maxInviteesPerRequest = 20
)

var ErrInvalidInvitee = errors.New("invalid invitee")

type inviteRequest struct {
	UserIDs []string `json:"user_ids"`
}

type inviteResponse struct {
	// ChannelID is the channel the call continues in. It differs from the
	// original channel only when Moved is true.
	ChannelID      string   `json:"channel_id"`
	Moved          bool     `json:"moved"`
	InvitedUserIDs []string `json:"invited_user_ids"`
	AddedUserIDs   []string `json:"added_user_ids"`
}

type pendingInvite struct {
	InviterID     string   `json:"inviter_id"`
	FromChannelID string   `json:"from_channel_id"`
	UserIDs       []string `json:"user_ids"`
}

func (p *Plugin) handleInviteToCall(w http.ResponseWriter, r *http.Request) {
	var res httpResponse
	defer p.httpAudit("handleInviteToCall", &res, w, r)

	userID := r.Header.Get("Mattermost-User-Id")
	channelID := mux.Vars(r)["call_id"]

	var payload inviteRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, requestBodyMaxSizeBytes)).Decode(&payload); err != nil {
		res.Err = err.Error()
		res.Code = http.StatusBadRequest
		return
	}

	resp, err := p.inviteToCall(userID, channelID, payload.UserIDs)
	if err != nil {
		p.LogError("handleInviteToCall", "err", err.Error())
		res.Err = err.Error()
		switch {
		case errors.Is(err, ErrNoPermissions):
			res.Code = http.StatusForbidden
		case errors.Is(err, ErrNoCallOngoing),
			errors.Is(err, ErrNotInCall),
			errors.Is(err, ErrNotAllowed),
			errors.Is(err, ErrInvalidInvitee):
			res.Code = http.StatusBadRequest
		default:
			res.Code = http.StatusInternalServerError
		}
		return
	}

	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(resp); err != nil {
		p.LogError("failed to encode invite response", "err", err.Error())
	}
}

// inviteToCall rings the given users for the call ongoing in channelID.
//
// - Public/private channels: users who are not members are added to the channel
// (the requester needs the permission to manage the channel's members).
// - DMs/GMs: membership is fixed, so if any user is not a member the call moves
// to the group message made of the current members plus the new users.
func (p *Plugin) inviteToCall(requesterID, channelID string, userIDs []string) (*inviteResponse, error) {
	userIDs = dedupe(userIDs)
	if len(userIDs) == 0 {
		return nil, fmt.Errorf("%w: no users given", ErrInvalidInvitee)
	}
	if len(userIDs) > maxInviteesPerRequest {
		return nil, fmt.Errorf("%w: at most %d users can be invited at once", ErrInvalidInvitee, maxInviteesPerRequest)
	}

	state, err := p.getCallState(channelID, false)
	if err != nil {
		return nil, fmt.Errorf("failed to get call state: %w", err)
	}
	if state == nil {
		return nil, ErrNoCallOngoing
	}

	if !state.isUserIDInCall(requesterID) && !p.API.HasPermissionTo(requesterID, model.PermissionManageSystem) {
		return nil, fmt.Errorf("%w: only call participants can invite people", ErrNoPermissions)
	}

	channel, appErr := p.API.GetChannel(channelID)
	if appErr != nil {
		return nil, fmt.Errorf("failed to get channel: %w", appErr)
	}
	if channel.DeleteAt > 0 {
		return nil, fmt.Errorf("%w: channel is archived", ErrNotAllowed)
	}

	// Validate every invitee before making any change.
	var toInvite []string
	for _, userID := range userIDs {
		if userID == requesterID || state.isUserIDInCall(userID) {
			continue
		}
		user, appErr := p.API.GetUser(userID)
		if appErr != nil {
			return nil, fmt.Errorf("%w: user %s not found", ErrInvalidInvitee, userID)
		}
		if user.DeleteAt > 0 || user.IsBot {
			return nil, fmt.Errorf("%w: %s cannot join calls", ErrInvalidInvitee, user.Username)
		}
		toInvite = append(toInvite, userID)
	}

	resp := &inviteResponse{
		ChannelID:      channelID,
		InvitedUserIDs: []string{},
		AddedUserIDs:   []string{},
	}
	if len(toInvite) == 0 {
		return resp, nil
	}

	if channel.IsGroupOrDirect() {
		return p.inviteToGroupOrDirectCall(requesterID, channel, state, toInvite, resp)
	}

	return p.inviteToChannelCall(requesterID, channel, state, toInvite, resp)
}

func (p *Plugin) inviteToChannelCall(requesterID string, channel *model.Channel, state *callState, userIDs []string, resp *inviteResponse) (*inviteResponse, error) {
	manageMembersPerm := model.PermissionManagePublicChannelMembers
	if channel.Type == model.ChannelTypePrivate {
		manageMembersPerm = model.PermissionManagePrivateChannelMembers
	}

	var toAdd []string
	for _, userID := range userIDs {
		if _, appErr := p.API.GetChannelMember(channel.Id, userID); appErr == nil {
			continue
		} else if appErr.StatusCode != http.StatusNotFound {
			return nil, fmt.Errorf("failed to get channel member: %w", appErr)
		}

		if tm, appErr := p.API.GetTeamMember(channel.TeamId, userID); appErr != nil || tm.DeleteAt > 0 {
			return nil, fmt.Errorf("%w: user %s is not a member of the channel's team", ErrInvalidInvitee, userID)
		}
		toAdd = append(toAdd, userID)
	}

	if len(toAdd) > 0 && !p.API.HasPermissionToChannel(requesterID, channel.Id, manageMembersPerm) {
		return nil, fmt.Errorf("%w: adding people to this channel requires permission to manage its members", ErrNoPermissions)
	}

	for _, userID := range toAdd {
		if _, appErr := p.API.AddUserToChannel(channel.Id, userID, requesterID); appErr != nil {
			return nil, fmt.Errorf("failed to add user %s to channel: %w", userID, appErr)
		}
		resp.AddedUserIDs = append(resp.AddedUserIDs, userID)
	}

	p.ringInvitees(channel.Id, &state.Call, requesterID, userIDs)
	resp.InvitedUserIDs = userIDs

	return resp, nil
}

func (p *Plugin) inviteToGroupOrDirectCall(requesterID string, channel *model.Channel, state *callState, userIDs []string, resp *inviteResponse) (*inviteResponse, error) {
	members, appErr := p.API.GetUsersInChannel(channel.Id, model.ChannelSortByUsername, 0, model.ChannelGroupMaxUsers+1)
	if appErr != nil {
		return nil, fmt.Errorf("failed to get channel members: %w", appErr)
	}
	memberIDs := make([]string, 0, len(members))
	for _, m := range members {
		memberIDs = append(memberIDs, m.Id)
	}

	var newUserIDs []string
	for _, userID := range userIDs {
		if !slices.Contains(memberIDs, userID) {
			newUserIDs = append(newUserIDs, userID)
		}
	}

	// Everyone is already in the DM/GM: just ring them.
	if len(newUserIDs) == 0 {
		p.ringInvitees(channel.Id, &state.Call, requesterID, userIDs)
		resp.InvitedUserIDs = userIDs
		return resp, nil
	}

	if !p.licenseChecker.GroupCallsAllowed() {
		return nil, fmt.Errorf("%w: adding people to a direct message call requires group calls to be allowed", ErrNotAllowed)
	}
	if !p.API.HasPermissionTo(requesterID, model.PermissionCreateGroupChannel) {
		return nil, fmt.Errorf("%w: you cannot create group messages", ErrNoPermissions)
	}

	allIDs := append(slices.Clone(memberIDs), newUserIDs...)
	if len(allIDs) > model.ChannelGroupMaxUsers {
		return nil, fmt.Errorf("%w: group messages are limited to %d people, start the call in a channel instead",
			ErrNotAllowed, model.ChannelGroupMaxUsers)
	}

	gm, appErr := p.API.GetGroupChannel(allIDs)
	if appErr != nil {
		return nil, fmt.Errorf("failed to get or create group channel: %w", appErr)
	}

	resp.ChannelID = gm.Id
	resp.Moved = true
	resp.AddedUserIDs = newUserIDs
	resp.InvitedUserIDs = userIDs

	// A call may already be ongoing in that group message: ring right away.
	if gmState, err := p.getCallState(gm.Id, false); err != nil {
		return nil, fmt.Errorf("failed to get call state: %w", err)
	} else if gmState != nil {
		p.ringInvitees(gm.Id, &gmState.Call, requesterID, userIDs)
	} else if err := p.storePendingInvite(gm.Id, pendingInvite{
		InviterID:     requesterID,
		FromChannelID: channel.Id,
		UserIDs:       userIDs,
	}); err != nil {
		return nil, err
	}

	// Tell everyone in the current call to switch to the group message.
	p.publishWebSocketEvent(wsEventCallMoved, map[string]interface{}{
		"channelID":      channel.Id,
		"call_id":        state.Call.ID,
		"new_channel_id": gm.Id,
		"mover_id":       requesterID,
	}, &WebSocketBroadcast{
		ChannelID:           channel.Id,
		ReliableClusterSend: true,
		UserIDs:             getUserIDsFromSessions(state.sessions),
	})

	return resp, nil
}

func (p *Plugin) ringInvitees(channelID string, call *public.Call, inviterID string, userIDs []string) {
	for _, userID := range userIDs {
		p.publishWebSocketEvent(wsEventCallInvite, map[string]interface{}{
			"channelID":  channelID,
			"call_id":    call.ID,
			"inviter_id": inviterID,
			"start_at":   call.StartAt,
		}, &WebSocketBroadcast{UserID: userID, ReliableClusterSend: true})
	}
}

func (p *Plugin) storePendingInvite(channelID string, inv pendingInvite) error {
	data, err := json.Marshal(inv)
	if err != nil {
		return fmt.Errorf("failed to marshal pending invite: %w", err)
	}
	if appErr := p.API.KVSetWithExpiry(pendingInviteKeyPrefix+channelID, data, pendingInviteTTLSecs); appErr != nil {
		return fmt.Errorf("failed to store pending invite: %w", appErr)
	}
	return nil
}

// sendPendingInvites rings the users waiting for a call that was moved to
// channelID. It's called once the call has started there.
func (p *Plugin) sendPendingInvites(channelID string, call *public.Call) {
	key := pendingInviteKeyPrefix + channelID
	data, appErr := p.API.KVGet(key)
	if appErr != nil {
		p.LogError("failed to get pending invite", "err", appErr.Error(), "channelID", channelID)
		return
	}
	if data == nil {
		return
	}

	// The invite is single use: consume it before ringing.
	if appErr := p.API.KVDelete(key); appErr != nil {
		p.LogError("failed to consume pending invite", "err", appErr.Error(), "channelID", channelID)
	}

	var inv pendingInvite
	if err := json.Unmarshal(data, &inv); err != nil {
		p.LogError("failed to unmarshal pending invite", "err", err.Error(), "channelID", channelID)
		return
	}

	p.ringInvitees(channelID, call, inv.InviterID, inv.UserIDs)
}

func dedupe(ids []string) []string {
	seen := make(map[string]bool, len(ids))
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		if id == "" || seen[id] || !model.IsValidId(id) {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}
