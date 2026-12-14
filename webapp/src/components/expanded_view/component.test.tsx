// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import type {UserSessionState} from '@mattermost/calls-common/lib/types';
import type {Channel} from '@mattermost/types/channels';
import type {UserProfile} from '@mattermost/types/users';
import {act, fireEvent, render, screen, within} from '@testing-library/react';
import React from 'react';
import {createIntl, RawIntlProvider} from 'react-intl';
import {Provider} from 'react-redux';
import type {AnyAction} from 'redux';
import {VideoInputPermissionsError} from 'src/client';
import pluginReducer from 'src/reducers';
import {mockStore} from 'src/testUtils';
import {CallsConfigDefault} from 'src/types/types';

// The component reads window.ProductApi at module scope for its contextType, so the global has
// to exist before it is required.
type WebSocketClient = React.ContextType<typeof window.ProductApi.WebSocketProvider>;
const WebSocketProvider = React.createContext<WebSocketClient>(null as unknown as WebSocketClient);
window.ProductApi = {
    WebSocketProvider,
} as unknown as typeof window.ProductApi;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const {default: ExpandedView, isActiveElementInteractable} = require('./component');

type Props = React.ComponentProps<typeof ExpandedView>;

// Ships as ESM, which jest won't parse.
jest.mock('media-chrome/dist/react', () => ({
    MediaControlBar: 'div',
    MediaController: 'div',
    MediaFullscreenButton: 'div',
}));

jest.mock('src/components/dot_menu/dot_menu', () => ({
    __esModule: true,
    default: 'div',
    DotMenuButton: 'div',
    DropdownMenu: 'div',
    DropdownMenuItem: 'div',
}));

// Each tile has its own tests; the grid only has to say it took over the body.
jest.mock('./participants_grid', () => ({
    ParticipantsGrid: () => <div data-testid={'calls-popout-participants-grid'}/>,
}));

const intl = createIntl({locale: 'en', messages: {}});

const dmChannelID = 'dm-channel-id';
const callID = 'call-id';
const calleeID = 'other-user-id';

const caller = {id: 'user-id', username: 'caller', first_name: 'First1', last_name: 'Last1', roles: ''} as UserProfile;
const callee = {id: calleeID, username: 'callee', first_name: 'First2', last_name: 'Last2', roles: ''} as UserProfile;

const dmChannel = {
    id: dmChannelID,
    team_id: 'team-id',
    name: `user-id__${calleeID}`,
    display_name: 'First2 Last2',
    type: 'D',
} as Channel;

const stubSession = (sessionID: string, userID: string, video = false): UserSessionState => ({
    session_id: sessionID,
    user_id: userID,
    unmuted: false,
    raised_hand: 0,
    video,
});

// The expanded view pulls on far more of the plugin store than this test cares about, so the
// slice starts from what the real reducers produce rather than a hand-written stub.
const basePluginState = pluginReducer(undefined, {type: '@@INIT'} as AnyAction);

const dmState = (sessions: UserSessionState[]) => ({
    'plugins-com.mattermost.calls': {
        ...basePluginState,
        calls: {[dmChannelID]: {ID: callID, channelID: dmChannelID, ownerID: 'user-id', startAt: 0, threadID: ''}},
        sessions: {[dmChannelID]: Object.fromEntries(sessions.map((s) => [s.session_id, s]))},
        callsConfig: {...CallsConfigDefault, EnableVideo: true},
    },
    entities: {
        channels: {channels: {[dmChannelID]: dmChannel}},
        users: {currentUserId: 'user-id', profiles: {'user-id': caller, [calleeID]: callee}},
    },
});

const props = {
    theme: {sidebarBg: '#1e325c', centerChannelColor: '#3f4350'},
    show: true,
    currentUserID: 'user-id',
    currentTeamID: 'team-id',
    profiles: {'user-id': caller, [calleeID]: callee},
    sessions: [],
    sessionsMap: {},
    callHostID: 'user-id',
    callHostChangeAt: 0,
    isRecording: false,
    hideExpandedView: jest.fn(),
    showScreenSourceModal: jest.fn(),
    prefetchThread: jest.fn(),
    channel: dmChannel,
    channelDisplayName: dmChannel.display_name,
    connectedDMUser: callee,
    threadID: '',
    threadUnreadReplies: 0,
    threadUnreadMentions: 0,
    allowScreenSharing: true,
    recordingsEnabled: false,
    recordingMaxDuration: 0,
    startCallRecording: jest.fn(),
    recordingPromptDismissedAt: jest.fn(),
    transcriptionsEnabled: false,
    isAdmin: false,
    hostControlsAllowed: false,
    openModal: jest.fn(),
    enableVideo: true,
    otherSessions: [],
    isDMCalling: true,
    clientConnecting: false,
    intl,
} as unknown as Props;

// componentDidMount bails (and skips the keyboard listeners) without a websocket context.
const wsContext = {
    sendMessage: jest.fn(),
    addFirstConnectListener: jest.fn(),
    removeFirstConnectListener: jest.fn(),
};

const renderExpandedView = (sessions: UserSessionState[], overrides: Partial<Props> = {}, withWsContext = false) => render(
    <Provider store={mockStore(dmState(sessions))}>
        <RawIntlProvider value={intl}>
            <WebSocketProvider.Provider value={(withWsContext ? wsContext : null) as unknown as WebSocketClient}>
                <ExpandedView
                    {...props}
                    sessions={sessions}
                    currentSession={sessions.find((s) => s.user_id === 'user-id')}
                    otherSessions={sessions.filter((s) => s.user_id !== 'user-id')}
                    isDMCalling={sessions.every((s) => s.user_id === 'user-id')}
                    {...overrides}
                />
            </WebSocketProvider.Provider>
        </RawIntlProvider>
    </Provider>,
);

describe('ExpandedView', () => {
    beforeEach(() => {
        window.callsClient = {
            disconnect: jest.fn(),
            channelID: dmChannelID,
            getSessionID: () => 'session-1',
            getRemoteVoiceTracks: () => [],
            getRemoteScreenStream: () => null,
            getLocalScreenStream: () => null,
            getAudioDevices: () => ({inputs: [], outputs: []}),
            getVideoDevices: () => [],
            getRemoteVideoStream: () => null,
            getRemoteVideoStreams: () => ({}),
            localVideoStream: null,

            // A joined client has its audio track; without it the audio permissions banner takes priority.
            audioTrack: {},
            on: jest.fn(),
            off: jest.fn(),
        } as unknown as (typeof window)['callsClient'];
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    // With the camera off nobody has video, so the grid keeps the body and renders the callee
    // placeholder itself.
    test('a ringing DM call with the camera off leaves the body to the participants grid', () => {
        renderExpandedView([stubSession('session-1', 'user-id')]);

        expect(screen.getByTestId('calls-popout-participants-grid')).toBeInTheDocument();
        expect(screen.queryByTestId('calls-popout-video-profile-ringing')).not.toBeInTheDocument();
    });

    test('a ringing DM call with the camera on still shows the callee', () => {
        renderExpandedView([stubSession('session-1', 'user-id', true)]);

        expect(screen.queryByTestId('calls-popout-participants-grid')).not.toBeInTheDocument();
        expect(screen.getByTestId('calls-popout-video-profile-ringing')).toBeInTheDocument();
    });

    test('the ringing callee avatar pulses', () => {
        renderExpandedView([stubSession('session-1', 'user-id', true)]);

        expect(within(screen.getByTestId('calls-popout-video-profile-ringing')).getByAltText(/profile image/)).toHaveClass('pulsingAnimation');
    });

    // The callee's placeholder takes the main area, so the caller's own video moves to the top
    // strip exactly as it does once the call is answered.
    test('a ringing DM call with the camera on keeps the caller in the top strip', () => {
        renderExpandedView([stubSession('session-1', 'user-id', true)]);

        expect(screen.getByTestId('calls-popout-video-profile-self')).toBeInTheDocument();
    });

    test('releasing push-to-talk after focus moves into an editor still mutes', () => {
        const unmute = jest.fn();
        const mute = jest.fn();
        Object.assign(window.callsClient as object, {unmute, mute, getAudioDevices: () => ({inputs: [], outputs: []}), getVideoDevices: () => [], getRemoteVideoStream: () => null, getRemoteVideoStreams: () => ({})});
        renderExpandedView([stubSession('session-1', 'user-id')], {}, true);

        const space = {key: ' ', code: 'Space', bubbles: true};
        fireEvent.keyDown(window, space);
        expect(unmute).toHaveBeenCalledTimes(1);

        const editor = document.createElement('div');
        editor.tabIndex = 0;
        Object.defineProperty(editor, 'isContentEditable', {value: true});
        document.body.appendChild(editor);
        editor.focus();

        fireEvent.keyUp(window, space);
        expect(mute).toHaveBeenCalledTimes(1);

        editor.remove();
    });

    test('an answered DM call with the camera on drops the callee placeholder', () => {
        renderExpandedView([stubSession('session-1', 'user-id', true), stubSession('session-2', calleeID)]);

        expect(screen.queryByTestId('calls-popout-video-profile-ringing')).not.toBeInTheDocument();
    });

    // Video is off until the user starts it, so not having a local video stream is not a sign that
    // camera permissions are missing.
    describe('camera permissions banner', () => {
        const bannerText = 'Allow camera access to Mattermost.';

        // With no devices the missing-device banners take priority and would mask the one under test.
        beforeEach(() => {
            Object.assign(window.callsClient as object, {
                getAudioDevices: () => ({inputs: [{deviceId: 'mic'}], outputs: []}),
                getVideoDevices: () => [{deviceId: 'cam'}],
            });
        });

        test('is not shown on mount when video simply has not been started', () => {
            renderExpandedView([stubSession('session-1', 'user-id')], {}, true);

            expect(screen.queryByText(bannerText)).not.toBeInTheDocument();
        });

        test('is shown on mount when the client failed to get camera permissions', () => {
            (window.callsClient as unknown as {videoPermissionsMissing: boolean}).videoPermissionsMissing = true;
            renderExpandedView([stubSession('session-1', 'user-id')], {}, true);

            expect(screen.getByText(bannerText)).toBeInTheDocument();
        });

        test('is shown when the client later emits a video permissions error', () => {
            renderExpandedView([stubSession('session-1', 'user-id')], {}, true);

            const onMock = window.callsClient!.on as unknown as jest.Mock;
            const errorHandler = onMock.mock.calls.find(([ev]) => ev === 'error')![1];
            act(() => errorHandler(VideoInputPermissionsError));

            expect(screen.getByText(bannerText)).toBeInTheDocument();
        });
    });
});

describe('isActiveElementInteractable', () => {
    afterEach(() => {
        document.body.innerHTML = '';
        (document.activeElement as HTMLElement | null)?.blur();
    });

    test('returns false when nothing is focused', () => {
        jest.spyOn(document, 'activeElement', 'get').mockReturnValueOnce(null);

        expect(isActiveElementInteractable()).toBe(false);
    });

    test.each(['input', 'select', 'button', 'textarea'])('returns true for a focused %s', (tag) => {
        const el = document.createElement(tag);
        document.body.appendChild(el);
        el.focus();

        expect(isActiveElementInteractable()).toBe(true);
    });

    // jsdom doesn't implement isContentEditable, so it's defined explicitly.
    test('returns true for a focused contenteditable element', () => {
        const el = document.createElement('div');
        el.tabIndex = 0;
        Object.defineProperty(el, 'isContentEditable', {value: true});
        document.body.appendChild(el);
        el.focus();

        expect(isActiveElementInteractable()).toBe(true);
    });

    test('returns false for a focused non-editable element', () => {
        const el = document.createElement('div');
        el.tabIndex = 0;
        Object.defineProperty(el, 'isContentEditable', {value: false});
        document.body.appendChild(el);
        el.focus();

        expect(isActiveElementInteractable()).toBe(false);
    });
});

describe('ExpandedView group video', () => {
    const channelID = 'channel-id';
    const third = {id: 'user-3', username: 'third', first_name: 'First3', last_name: 'Last3', roles: ''} as UserProfile;
    const groupProfiles = {'user-id': caller, [calleeID]: callee, 'user-3': third};
    const channel = {id: channelID, team_id: 'team-id', name: 'town-square', display_name: 'Town Square', type: 'O'} as Channel;

    const renderGroupView = (sessions: UserSessionState[]) => render(
        <Provider
            store={mockStore({
                'plugins-com.mattermost.calls': {
                    ...basePluginState,
                    calls: {[channelID]: {ID: callID, channelID, ownerID: 'user-id', startAt: 0, threadID: ''}},
                    sessions: {[channelID]: Object.fromEntries(sessions.map((s) => [s.session_id, s]))},
                    callsConfig: {...CallsConfigDefault, EnableVideo: true},
                },
                entities: {
                    channels: {channels: {[channelID]: channel}},
                    users: {currentUserId: 'user-id', profiles: groupProfiles},
                },
            })}
        >
            <RawIntlProvider value={intl}>
                <WebSocketProvider.Provider value={null as unknown as WebSocketClient}>
                    <ExpandedView
                        {...props}
                        channel={channel}
                        channelDisplayName={channel.display_name}
                        connectedDMUser={undefined}
                        profiles={groupProfiles}
                        sessions={sessions}
                        currentSession={sessions.find((s) => s.user_id === 'user-id')}
                        otherSessions={sessions.filter((s) => s.user_id !== 'user-id')}
                        isDMCalling={false}
                    />
                </WebSocketProvider.Provider>
            </RawIntlProvider>
        </Provider>,
    );

    const sessions = [
        stubSession('session-1', 'user-id', true),
        stubSession('session-2', calleeID, true),
        stubSession('session-3', 'user-3'),
    ];

    beforeEach(() => {
        window.callsClient = {
            disconnect: jest.fn(),
            channelID,
            getSessionID: () => 'session-1',
            getRemoteVoiceTracks: () => [],
            getRemoteScreenStream: () => null,
            getLocalScreenStream: () => null,
            getAudioDevices: () => ({inputs: [], outputs: []}),
            getVideoDevices: () => [],
            getRemoteVideoStream: () => null,
            getRemoteVideoStreams: () => ({}),
            localVideoStream: null,
            audioTrack: {},
            on: jest.fn(),
            off: jest.fn(),
        } as unknown as (typeof window)['callsClient'];
    });

    afterEach(() => {
        window.callsClient = undefined;
    });

    test('speaker view shows the participant with a camera large and everyone else in the strip', () => {
        renderGroupView(sessions);

        expect(screen.queryByTestId('calls-popout-participants-grid')).not.toBeInTheDocument();

        // One large tile (the other participant with video) plus the strip: self and the third user.
        expect(screen.getAllByTestId('calls-popout-group-video-other')).toHaveLength(2);
        expect(screen.getAllByTestId('calls-popout-group-video-self')).toHaveLength(1);
    });

    test('grid view shows a tile for every participant', () => {
        renderGroupView(sessions);

        fireEvent.click(screen.getByRole('button', {name: 'Switch to grid view'}));

        const grid = screen.getByTestId('calls-popout-group-video-grid');
        expect(within(grid).getAllByTestId(/calls-popout-group-video-/)).toHaveLength(3);
    });

    test('with every camera off the participants grid is shown', () => {
        renderGroupView(sessions.map((s) => ({...s, video: false})));

        expect(screen.getByTestId('calls-popout-participants-grid')).toBeInTheDocument();
    });
});
