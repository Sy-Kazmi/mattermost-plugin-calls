// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {UserSessionState} from '@mattermost/calls-common/lib/types';
import {Channel} from '@mattermost/types/channels';
import {UserProfile} from '@mattermost/types/users';
import {IDMappedObjects} from '@mattermost/types/utilities';
import React, {useState} from 'react';
import {useIntl} from 'react-intl';
import {hostMuteOthers} from 'src/actions';
import {AddPeoplePanel} from 'src/components/add_people/add_people_panel';
import {Participant} from 'src/components/call_widget/participant';
import CompassIcon from 'src/components/icons/compassIcon';
import MutedIcon from 'src/components/icons/muted_icon';
import {useHostControls} from 'src/components/use_host_controls';
import styled from 'styled-components';

type Props = {
    sessions: UserSessionState[];
    profiles: IDMappedObjects<UserProfile>;
    callHostID: string;
    onRemove: (sessionID: string, userID: string) => void;
    currentSession?: UserSessionState;
    screenSharingSession?: UserSessionState;
    callID?: string;
    channel?: Channel;
};

export const ParticipantsList = ({
    sessions,
    profiles,
    callHostID,
    onRemove,
    currentSession,
    screenSharingSession,
    callID,
    channel,
}: Props) => {
    const {formatMessage} = useIntl();
    const [addingPeople, setAddingPeople] = useState(false);
    const isHost = currentSession?.user_id === callHostID;
    const {hostControlsAvailable} = useHostControls(false, false, isHost);
    const showMuteOthers = hostControlsAvailable && sessions.some((s) => s.unmuted && s.user_id !== currentSession?.user_id);

    const renderParticipants = () => {
        return sessions.map((session) => (
            <Participant
                key={session.session_id}
                session={session}
                profile={profiles[session.user_id]}
                isYou={session.session_id === currentSession?.session_id}
                isHost={callHostID === session.user_id}
                iAmHost={isHost}
                isSharingScreen={screenSharingSession?.session_id === session.session_id}
                callID={callID}
                onRemove={() => onRemove(session.session_id, session.user_id)}
            />
        ));
    };

    if (addingPeople && callID && currentSession) {
        return (
            <div
                id='calls-widget-participants-menu'
                style={styles.addPeople}
            >
                <AddPeoplePanel
                    callID={callID}
                    channel={channel}
                    currentUserID={currentSession.user_id}
                    participantIDs={sessions.map((s) => s.user_id)}
                    onClose={() => setAddingPeople(false)}
                />
            </div>
        );
    }

    return (
        <div
            id='calls-widget-participants-menu'
            className='Menu'
        >
            <ul
                id='calls-widget-participants-list'
                className='Menu__content dropdown-menu'
                style={styles.participantsList}
            >
                <li
                    className='MenuHeader'
                    style={styles.participantsListHeader}
                >
                    {formatMessage({defaultMessage: 'Participants'})}
                    {showMuteOthers &&
                        <MuteOthersButton onClick={() => hostMuteOthers(callID)}>
                            <MutedIcon
                                fill='var(--button-bg)'
                                style={{width: '12px', height: '12px'}}
                            />
                            {formatMessage({defaultMessage: 'Mute others'})}
                        </MuteOthersButton>
                    }
                    {callID && currentSession &&
                        <HeaderButton
                            data-testid='calls-widget-add-people'
                            onClick={() => setAddingPeople(true)}
                            $first={!showMuteOthers}
                        >
                            <CompassIcon icon='account-plus-outline'/>
                            {formatMessage({defaultMessage: 'Add people'})}
                        </HeaderButton>
                    }
                </li>
                {renderParticipants()}
            </ul>
        </div>
    );
};

const styles: Record<string, React.CSSProperties> = ({
    addPeople: {
        width: '100%',
        position: 'relative',

        /* @ts-ignore */
        appRegion: 'no-drag',
    },
    participantsList: {
        width: '100%',
        minWidth: 'revert',
        maxWidth: 'revert',
        maxHeight: '200px',
        overflow: 'auto',
        position: 'relative',
        borderRadius: '8px',
        border: '1px solid rgba(var(--center-channel-color-rgb), 0.16)',
        boxShadow: 'none',
        margin: 0,

        /* @ts-ignore */
        appRegion: 'no-drag',
    },
    participantsListHeader: {
        position: 'sticky',
        top: '0',
        transform: 'translateY(-8px)',
        padding: '8px 0 0 20px',
        color: 'var(--center-channel-color)',
        background: 'var(--center-channel-bg)',

        /* @ts-ignore */
        appRegion: 'drag',
    },
});

const MuteOthersButton = styled.button`
    display: flex;
    padding: 4px 10px;
    margin-right: 8px;
    margin-left: auto;
    gap: 6px;
    font-family: 'Open Sans', sans-serif;
    font-size: 11px;
    font-weight: 600;
    line-height: 16px;
    color: var(--button-bg);
    align-items: center;

    border: none;
    background: none;
    border-radius: 4px;

    &:hover {
        // thanks style sheets...
        background: rgba(var(--button-bg-rgb), 0.08) !important;
    }

    i {
        font-size: 14px;
    }
`;

const HeaderButton = styled(MuteOthersButton)<{$first: boolean}>`
    margin-left: ${({$first}) => ($first ? 'auto' : '0')};
`;
