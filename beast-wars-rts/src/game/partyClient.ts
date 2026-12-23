import {
  ChatChannel,
  ChatMessage,
  ClientWsMessage,
  OnlineStateSnapshot,
  PartyState,
  PlayerCommand,
  PresenceState,
  PublicProfileStats,
  QuickMatchMode,
  QuickMatchState,
  ServerWsMessage,
} from './partyTypes';
import { Difficulty, MapId, PlayerSlot, RaceChoice, TeamId } from './types';

export interface PartyClientHandlers {
  onPartyUpdate: (party: PartyState | null, mySlot: PlayerSlot | null) => void;
  onQuickMatchUpdate?: (quickMatch: QuickMatchState | null, mySlot: PlayerSlot | null) => void;
  onProfileState?: (profile: PublicProfileStats) => void;
  onProfileError?: (message: string) => void;
  onPresenceUpdate?: (presence: PresenceState) => void;
  onError: (message: string) => void;
  onMatchStart: (payload: {
    mapId: MapId;
    difficulty: Difficulty;
    mySlot: PlayerSlot;
    playerNames: Partial<Record<PlayerSlot, string>>;
    playerElos?: Partial<Record<PlayerSlot, number>>;
    snapshot: OnlineStateSnapshot;
    isQuickMatch?: boolean;
  }) => void;
  onMatchState: (snapshot: OnlineStateSnapshot) => void;
  onMatchEnd: (
    winnerSlot: PlayerSlot | null,
    snapshot: OnlineStateSnapshot,
    winnerTeam?: TeamId | null,
    eloDeltas?: Partial<Record<PlayerSlot, number>>,
    newElos?: Partial<Record<PlayerSlot, number>>
  ) => void;
  onChatMessage?: (message: ChatMessage) => void;
  onConnectionChange?: (status: 'disconnected' | 'connecting' | 'connected') => void;
}

export class PartyClient {
  private ws: WebSocket | null = null;
  private handlers: PartyClientHandlers;
  private profileAuth: { profileId: string; profileSecret: string; name?: string } | null = null;
  private session: { code: string; token: string; slot: PlayerSlot } | null = null;
  private quickMatchSession: { sessionId: string; token: string; slot: PlayerSlot } | null = null;
  private isQueued = false;
  private pendingQueue: ClientWsMessage[] = [];
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private intentionallyClosed = false;

  constructor(handlers: PartyClientHandlers) {
    this.handlers = handlers;
  }

  public updateHandlers(handlers: PartyClientHandlers) {
    this.handlers = handlers;
  }

  private ensureSocket() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    this.intentionallyClosed = false;
    this.handlers.onConnectionChange?.('connecting');
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.handlers.onConnectionChange?.('connected');
      if (this.profileAuth) {
        this.rawSend({
          type: 'profile:identify',
          profileId: this.profileAuth.profileId,
          profileSecret: this.profileAuth.profileSecret,
          name: this.profileAuth.name,
        });
      }
      if (this.quickMatchSession) {
        this.rawSend({
          type: 'matchmaking:rejoin',
          sessionId: this.quickMatchSession.sessionId,
          token: this.quickMatchSession.token,
        });
      } else if (this.session) {
        this.rawSend({
          type: 'party:rejoin',
          code: this.session.code,
          token: this.session.token,
        });
      }
      while (this.pendingQueue.length > 0 && ws.readyState === WebSocket.OPEN) {
        const next = this.pendingQueue.shift()!;
        this.rawSend(next);
      }
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      let msg: ServerWsMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerWsMessage;
      } catch {
        return;
      }

      if (msg.type === 'profile:state') {
        this.handlers.onProfileState?.(msg.profile);
      } else if (msg.type === 'profile:error') {
        this.handlers.onProfileError?.(msg.message);
      } else if (msg.type === 'presence:state') {
        this.handlers.onPresenceUpdate?.(msg.presence);
      } else if (msg.type === 'party:joined') {
        this.quickMatchSession = null;
        this.isQueued = false;
        this.session = { code: msg.code, token: msg.token, slot: msg.slot };
        this.handlers.onPartyUpdate(msg.party, msg.slot);
      } else if (msg.type === 'party:state') {
        this.handlers.onPartyUpdate(msg.party, this.session?.slot ?? null);
      } else if (msg.type === 'matchmaking:state') {
        this.session = null;
        if (msg.state.status === 'QUEUED') {
          this.isQueued = true;
          this.quickMatchSession = null;
        } else if (msg.state.sessionId) {
          this.isQueued = false;
          if (msg.token && msg.mySlot !== undefined && msg.mySlot !== null) {
            this.quickMatchSession = {
              sessionId: msg.state.sessionId,
              token: msg.token,
              slot: msg.mySlot,
            };
          }
        }
        this.handlers.onQuickMatchUpdate?.(
          msg.state,
          msg.mySlot ?? this.quickMatchSession?.slot ?? null
        );
      } else if (msg.type === 'matchmaking:cancelled') {
        this.isQueued = false;
        this.quickMatchSession = null;
        this.handlers.onQuickMatchUpdate?.(null, null);
      } else if (msg.type === 'party:error') {
        if (this.isQueued && !this.session && !this.quickMatchSession) {
          this.isQueued = false;
          this.handlers.onQuickMatchUpdate?.(null, null);
        }
        this.handlers.onError(msg.message);
      } else if (msg.type === 'match:started') {
        this.handlers.onMatchStart({
          mapId: msg.mapId,
          difficulty: msg.difficulty,
          mySlot: msg.mySlot,
          playerNames: msg.playerNames,
          playerElos: msg.playerElos,
          snapshot: msg.snapshot,
          isQuickMatch: msg.isQuickMatch,
        });
      } else if (msg.type === 'match:state') {
        this.handlers.onMatchState(msg.snapshot);
      } else if (msg.type === 'match:chat') {
        this.handlers.onChatMessage?.(msg.message);
      } else if (msg.type === 'match:ended') {
        this.handlers.onMatchEnd(
          msg.winnerSlot,
          msg.snapshot,
          msg.winnerTeam,
          msg.eloDeltas,
          msg.newElos
        );
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      // onclose handles reconnect
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.handlers.onConnectionChange?.('disconnected');
      if (!this.intentionallyClosed && (this.session || this.quickMatchSession)) {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => {
          this.ensureSocket();
        }, 1200);
      } else if (!this.intentionallyClosed && this.isQueued) {
        this.isQueued = false;
        this.handlers.onQuickMatchUpdate?.(null, null);
        this.handlers.onError('Connection lost while in matchmaking queue. Please search again.');
      }
    };
  }

  private rawSend(msg: ClientWsMessage) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private send(msg: ClientWsMessage) {
    this.ensureSocket();
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.rawSend(msg);
    } else {
      this.pendingQueue.push(msg);
    }
  }

  public setProfileCredentials(profileId: string, profileSecret: string, name?: string) {
    this.profileAuth = { profileId, profileSecret, name };
  }

  public identifyProfile(profileId: string, profileSecret: string, name?: string) {
    this.profileAuth = { profileId, profileSecret, name };
    this.send({ type: 'profile:identify', profileId, profileSecret, name });
  }

  public updateProfileName(profileId: string, profileSecret: string, name: string) {
    this.profileAuth = { profileId, profileSecret, name };
    this.send({ type: 'profile:update_name', profileId, profileSecret, name });
  }

  public joinMatchmaking(mode: QuickMatchMode, playerName: string, race: RaceChoice) {
    this.session = null;
    this.quickMatchSession = null;
    this.isQueued = true;
    this.pendingQueue = [];
    this.send({
      type: 'matchmaking:join',
      mode,
      playerName,
      race,
      profileId: this.profileAuth?.profileId,
      profileSecret: this.profileAuth?.profileSecret,
    });
  }

  private clearActiveSession() {
    this.session = null;
    this.quickMatchSession = null;
    this.isQueued = false;
    this.pendingQueue = [];
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  public cancelMatchmaking() {
    if (!this.isQueued || this.quickMatchSession) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.rawSend({ type: 'matchmaking:cancel' });
    }
    this.clearActiveSession();
    this.handlers.onQuickMatchUpdate?.(null, null);
  }

  public voteMatchmakingMap(mapId: MapId) {
    if (!this.quickMatchSession) return;
    this.send({ type: 'matchmaking:vote', mapId });
  }

  public leaveQuickMatch() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.rawSend({ type: 'matchmaking:leave' });
    }
    this.clearActiveSession();
    this.handlers.onQuickMatchUpdate?.(null, null);
  }

  public createParty(playerName: string, race: RaceChoice) {
    this.session = null;
    this.quickMatchSession = null;
    this.isQueued = false;
    this.pendingQueue = [];
    this.send({
      type: 'party:create',
      playerName,
      race,
      profileId: this.profileAuth?.profileId,
      profileSecret: this.profileAuth?.profileSecret,
    });
  }

  public joinParty(code: string, playerName: string, race: RaceChoice) {
    this.session = null;
    this.quickMatchSession = null;
    this.isQueued = false;
    this.pendingQueue = [];
    this.send({
      type: 'party:join',
      code: code.trim().toUpperCase(),
      playerName,
      race,
      profileId: this.profileAuth?.profileId,
      profileSecret: this.profileAuth?.profileSecret,
    });
  }

  public leaveParty() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.rawSend({ type: 'party:leave' });
    }
    this.clearActiveSession();
    this.handlers.onPartyUpdate(null, null);
  }

  public disposeSession() {
    this.session = null;
    this.quickMatchSession = null;
    this.isQueued = false;
    this.pendingQueue = [];
    this.intentionallyClosed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  public updatePlayer(updates: { race?: RaceChoice; team?: TeamId; ready?: boolean; name?: string }) {
    if (!this.session) return;
    this.send({ type: 'party:update_player', ...updates });
  }

  public updateSettings(updates: {
    mapId?: MapId;
    difficulty?: Difficulty;
    fillWithAi?: boolean;
    aiCount?: number;
    aiRaces?: RaceChoice[];
    aiTeams?: TeamId[];
  }) {
    if (!this.session) return;
    this.send({ type: 'party:update_settings', ...updates });
  }

  public startBattle() {
    if (!this.session) return;
    this.send({ type: 'party:start' });
  }

  public returnToLobby() {
    if (!this.session) return;
    this.send({ type: 'party:return_lobby' });
  }

  public sendCommand(cmd: PlayerCommand) {
    if (!this.session && !this.quickMatchSession) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.rawSend({ type: 'match:cmd', cmd });
    }
  }

  public sendChat(channel: ChatChannel, text: string) {
    if (!this.session && !this.quickMatchSession) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.rawSend({ type: 'match:chat', channel, text: trimmed });
    }
  }
}
