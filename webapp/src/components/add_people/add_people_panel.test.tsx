// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {Channel} from '@mattermost/types/channels';
import {UserProfile} from '@mattermost/types/users';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import React from 'react';
import {createIntl, RawIntlProvider} from 'react-intl';

jest.mock('src/actions', () => ({
    inviteToCall: jest.fn(),
}));

jest.mock('src/rest_client', () => ({
    __esModule: true,
    default: {
        searchUsers: jest.fn(),
        getProfilePictureUrl: jest.fn(() => ''),
    },
}));

jest.mock('src/log', () => ({
    logErr: jest.fn(),
}));

/* eslint-disable import/order */
import {inviteToCall} from 'src/actions';
import RestClient from 'src/rest_client';

import {AddPeoplePanel} from './add_people_panel';
/* eslint-enable import/order */

const intl = createIntl({locale: 'en', messages: {}});

const user = (id: string, extra: Partial<UserProfile> = {}) => ({
    id,
    username: id,
    first_name: '',
    last_name: '',
    nickname: '',
    delete_at: 0,
    is_bot: false,
    last_picture_update: 0,
    ...extra,
} as UserProfile);

const renderPanel = (channel: Partial<Channel>, onClose = jest.fn()) => {
    render(
        <RawIntlProvider value={intl}>
            <AddPeoplePanel
                callID='call-id'
                channel={channel as Channel}
                currentUserID='me'
                participantIDs={['me', 'already-in-call']}
                onClose={onClose}
            />
        </RawIntlProvider>,
    );
    return onClose;
};

describe('AddPeoplePanel', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('searches within the team for a channel call and hides participants and bots', async () => {
        (RestClient.searchUsers as jest.Mock).mockResolvedValue([
            user('already-in-call'),
            user('bot', {is_bot: true}),
            user('alice'),
        ]);
        renderPanel({id: 'call-id', type: 'O', team_id: 'team-id'});

        fireEvent.change(screen.getByTestId('calls-add-people-input'), {target: {value: 'a'}});

        expect(await screen.findByText('@alice')).toBeInTheDocument();
        expect(screen.queryByText('@already-in-call')).not.toBeInTheDocument();
        expect(screen.queryByText('@bot')).not.toBeInTheDocument();
        expect(RestClient.searchUsers).toHaveBeenCalledWith('a', expect.objectContaining({team_id: 'team-id'}));
        expect(screen.getByText('People not in this channel will be added to it.')).toBeInTheDocument();
    });

    it('searches all users for a DM call and explains the move to a group message', async () => {
        (RestClient.searchUsers as jest.Mock).mockResolvedValue([user('alice')]);
        renderPanel({id: 'call-id', type: 'D', team_id: ''});

        fireEvent.change(screen.getByTestId('calls-add-people-input'), {target: {value: 'a'}});

        expect(await screen.findByText('@alice')).toBeInTheDocument();
        expect(RestClient.searchUsers).toHaveBeenCalledWith('a', expect.objectContaining({team_id: undefined}));
        expect(screen.getByText(/move to a new group message/)).toBeInTheDocument();
    });

    it('invites the selected people and closes', async () => {
        (RestClient.searchUsers as jest.Mock).mockResolvedValue([user('alice')]);
        (inviteToCall as jest.Mock).mockResolvedValue({});
        const onClose = renderPanel({id: 'call-id', type: 'O', team_id: 'team-id'});

        expect(screen.getByTestId('calls-add-people-submit')).toBeDisabled();

        fireEvent.change(screen.getByTestId('calls-add-people-input'), {target: {value: 'a'}});
        fireEvent.click(await screen.findByText('@alice'));
        fireEvent.click(screen.getByTestId('calls-add-people-submit'));

        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(inviteToCall).toHaveBeenCalledWith('call-id', ['alice']);
    });

    it('shows the server error and stays open', async () => {
        (RestClient.searchUsers as jest.Mock).mockResolvedValue([user('alice')]);
        (inviteToCall as jest.Mock).mockRejectedValue(new Error('group messages are limited to 8 people'));
        const onClose = renderPanel({id: 'call-id', type: 'G', team_id: ''});

        fireEvent.change(screen.getByTestId('calls-add-people-input'), {target: {value: 'a'}});
        fireEvent.click(await screen.findByText('@alice'));
        fireEvent.click(screen.getByTestId('calls-add-people-submit'));

        expect(await screen.findByRole('alert')).toHaveTextContent('group messages are limited to 8 people');
        expect(onClose).not.toHaveBeenCalled();
    });
});
