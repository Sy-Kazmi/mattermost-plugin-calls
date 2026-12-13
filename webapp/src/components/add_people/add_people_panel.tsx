// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {ClientError} from '@mattermost/client';
import {Channel} from '@mattermost/types/channels';
import {UserProfile} from '@mattermost/types/users';
import React, {useEffect, useRef, useState} from 'react';
import {useIntl} from 'react-intl';
import {inviteToCall} from 'src/actions';
import Avatar from 'src/components/avatar/avatar';
import CompassIcon from 'src/components/icons/compassIcon';
import {logErr} from 'src/log';
import RestClient from 'src/rest_client';
import {getUserDisplayName} from 'src/utils';
import styled from 'styled-components';

const SEARCH_DEBOUNCE_MS = 250;
const SEARCH_LIMIT = 10;
const GROUP_MESSAGE_MAX_USERS = 8;

type Props = {
    callID: string;
    channel?: Channel;
    currentUserID: string;
    participantIDs: string[];
    onClose: () => void;
};

// AddPeoplePanel lets a call participant search users and invite them into the
// ongoing call. In channels, people who are not members are added to the
// channel. In DMs/GMs, adding people moves the call to a new group message.
export const AddPeoplePanel = ({callID, channel, currentUserID, participantIDs, onClose}: Props) => {
    const {formatMessage} = useIntl();
    const [term, setTerm] = useState('');
    const [results, setResults] = useState<UserProfile[]>([]);
    const [selected, setSelected] = useState<UserProfile[]>([]);
    const [searching, setSearching] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const inputRef = useRef<HTMLInputElement>(null);

    const isGroupOrDirect = channel?.type === 'D' || channel?.type === 'G';

    useEffect(() => {
        inputRef.current?.focus();
    }, []);

    useEffect(() => {
        const trimmed = term.trim();
        if (!trimmed) {
            setResults([]);
            return undefined;
        }

        let cancelled = false;
        const timeout = setTimeout(async () => {
            setSearching(true);
            try {
                const users = await RestClient.searchUsers(trimmed, {

                    // In DMs/GMs anyone can be added; in channels only team members.
                    team_id: isGroupOrDirect ? undefined : channel?.team_id,
                    allow_inactive: false,
                    limit: SEARCH_LIMIT,
                });
                if (!cancelled) {
                    setResults(users);
                }
            } catch (err) {
                logErr(err);
            } finally {
                if (!cancelled) {
                    setSearching(false);
                }
            }
        }, SEARCH_DEBOUNCE_MS);

        return () => {
            cancelled = true;
            clearTimeout(timeout);
        };
    }, [term, channel?.team_id, isGroupOrDirect]);

    const excluded = new Set([currentUserID, ...participantIDs, ...selected.map((u) => u.id)]);
    const candidates = results.filter((u) => !excluded.has(u.id) && !u.is_bot && !u.delete_at);

    const select = (user: UserProfile) => {
        setSelected([...selected, user]);
        setTerm('');
        setResults([]);
        setError('');
        inputRef.current?.focus();
    };

    const unselect = (userID: string) => {
        setSelected(selected.filter((u) => u.id !== userID));
    };

    const onSubmit = async () => {
        if (selected.length === 0 || submitting) {
            return;
        }
        setSubmitting(true);
        setError('');
        try {
            await inviteToCall(callID, selected.map((u) => u.id));

            // When the call moves to a group message, the server tells every
            // participant (us included) to switch over a websocket event.
            onClose();
        } catch (err) {
            logErr(err);
            setError((err as ClientError)?.message || formatMessage({defaultMessage: 'Could not add people to the call.'}));
            setSubmitting(false);
        }
    };

    const onKeyDown = (ev: React.KeyboardEvent<HTMLInputElement>) => {
        if (ev.key === 'Escape') {
            ev.stopPropagation();
            onClose();
        } else if (ev.key === 'Enter') {
            ev.preventDefault();
            if (candidates.length > 0) {
                select(candidates[0]);
            } else if (!term) {
                onSubmit();
            }
        } else if (ev.key === 'Backspace' && !term && selected.length > 0) {
            unselect(selected[selected.length - 1].id);
        }
    };

    let hint = formatMessage({defaultMessage: 'People not in this channel will be added to it.'});
    if (isGroupOrDirect) {
        hint = formatMessage({
            defaultMessage: 'The call will move to a new group message with everyone (up to {max} people).',
        }, {max: GROUP_MESSAGE_MAX_USERS});
    }

    return (
        <Panel
            data-testid='calls-add-people-panel'
            onClick={(ev) => ev.stopPropagation()}
        >
            <Header>
                <span>{formatMessage({defaultMessage: 'Add people to call'})}</span>
                <IconButton
                    className='style--none'
                    onClick={onClose}
                    aria-label={formatMessage({defaultMessage: 'Close'})}
                >
                    <CompassIcon icon='close'/>
                </IconButton>
            </Header>

            <InputBox onClick={() => inputRef.current?.focus()}>
                {selected.map((user) => (
                    <Chip key={user.id}>
                        {getUserDisplayName(user)}
                        <ChipRemove
                            className='style--none'
                            onClick={() => unselect(user.id)}
                            aria-label={formatMessage({defaultMessage: 'Remove {name}'}, {name: getUserDisplayName(user)})}
                        >
                            <CompassIcon icon='close'/>
                        </ChipRemove>
                    </Chip>
                ))}
                <Input
                    ref={inputRef}
                    data-testid='calls-add-people-input'
                    value={term}
                    onChange={(ev) => setTerm(ev.target.value)}
                    onKeyDown={onKeyDown}
                    placeholder={selected.length ? '' : formatMessage({defaultMessage: 'Search for people'})}
                    aria-label={formatMessage({defaultMessage: 'Search for people'})}
                />
            </InputBox>

            {term.trim() !== '' &&
                <Results role='listbox'>
                    {candidates.map((user) => (
                        <Result
                            key={user.id}
                            role='option'
                            aria-selected={false}
                            tabIndex={0}
                            onClick={() => select(user)}
                            onKeyDown={(ev) => ev.key === 'Enter' && select(user)}
                        >
                            <Avatar
                                size={20}
                                fontSize={9}
                                border={false}
                                url={RestClient.getProfilePictureUrl(user.id, user.last_picture_update)}
                            />
                            <ResultName>{getUserDisplayName(user)}</ResultName>
                            <ResultUsername>{formatMessage({defaultMessage: '@{username}'}, {username: user.username})}</ResultUsername>
                        </Result>
                    ))}
                    {!searching && candidates.length === 0 &&
                        <Empty>{formatMessage({defaultMessage: 'No people found'})}</Empty>
                    }
                </Results>
            }

            <Hint>{hint}</Hint>
            {error && <ErrorText role='alert'>{error}</ErrorText>}

            <Footer>
                <SubmitButton
                    data-testid='calls-add-people-submit'
                    disabled={selected.length === 0 || submitting}
                    onClick={onSubmit}
                >
                    {submitting ? formatMessage({defaultMessage: 'Adding…'}) : formatMessage({defaultMessage: 'Add'})}
                </SubmitButton>
            </Footer>
        </Panel>
    );
};

const Panel = styled.div`
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 12px;
    background: var(--center-channel-bg);
    color: var(--center-channel-color);
    border: 1px solid rgba(var(--center-channel-color-rgb), 0.16);
    border-radius: 8px;
    font-size: 12px;
    text-align: left;

    /* @ts-ignore */
    -webkit-app-region: no-drag;
`;

const Header = styled.div`
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-weight: 600;
    font-size: 14px;
`;

const IconButton = styled.button`
    display: flex;
    color: rgba(var(--center-channel-color-rgb), 0.56);

    &:hover {
        color: var(--center-channel-color);
    }
`;

const InputBox = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 4px 8px;
    min-height: 32px;
    align-items: center;
    border: 1px solid rgba(var(--center-channel-color-rgb), 0.16);
    border-radius: 4px;
    cursor: text;

    &:focus-within {
        border-color: var(--button-bg);
        box-shadow: inset 0 0 0 1px var(--button-bg);
    }
`;

const Input = styled.input`
    flex: 1;
    min-width: 80px;
    border: none;
    outline: none;
    background: transparent;
    color: var(--center-channel-color);
    font-size: 12px;
`;

const Chip = styled.span`
    display: inline-flex;
    align-items: center;
    padding: 2px 2px 2px 8px;
    border-radius: 12px;
    background: rgba(var(--center-channel-color-rgb), 0.08);
    font-weight: 600;
`;

const ChipRemove = styled.button`
    display: flex;
    font-size: 12px;
    color: rgba(var(--center-channel-color-rgb), 0.56);
`;

const Results = styled.ul`
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 160px;
    overflow: auto;
`;

const Result = styled.li`
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 4px;
    border-radius: 4px;
    cursor: pointer;

    &:hover, &:focus {
        background: rgba(var(--center-channel-color-rgb), 0.08);
        outline: none;
    }
`;

const ResultName = styled.span`
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
`;

const ResultUsername = styled.span`
    color: rgba(var(--center-channel-color-rgb), 0.56);
    white-space: nowrap;
`;

const Empty = styled.li`
    padding: 6px 4px;
    color: rgba(var(--center-channel-color-rgb), 0.56);
`;

const Hint = styled.div`
    color: rgba(var(--center-channel-color-rgb), 0.64);
`;

const ErrorText = styled.div`
    color: var(--error-text);
`;

const Footer = styled.div`
    display: flex;
    justify-content: flex-end;
`;

const SubmitButton = styled.button`
    padding: 6px 14px;
    border: none;
    border-radius: 4px;
    background: var(--button-bg);
    color: var(--button-color);
    font-weight: 600;
    font-size: 12px;

    &:disabled {
        background: rgba(var(--center-channel-color-rgb), 0.08);
        color: rgba(var(--center-channel-color-rgb), 0.32);
        cursor: not-allowed;
    }
`;
