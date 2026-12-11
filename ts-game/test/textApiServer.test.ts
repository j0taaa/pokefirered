import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { once } from 'node:events';
import { createTextApiServer } from '../src/api/textApiServer';
import { SessionManager } from '../src/api/sessionManager';
import { getCoins, setCoins } from '../src/game/decompCoins';
import { addBagItem, getBagQuantity } from '../src/game/bag';
import { getBerryPowder } from '../src/game/decompBerryPowder';
import { createDefaultParty } from '../src/game/pokemonStorage';

const servers: Server[] = [];

const startServer = async (sessionManager?: SessionManager): Promise<string> => {
  const server = createTextApiServer(sessionManager ? { sessionManager } : undefined);
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected server to listen on a TCP port.');
  }
  return `http://127.0.0.1:${address.port}`;
};

const readJson = async <T>(response: Response): Promise<T> => await response.json() as T;

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
});

describe('Text API server', () => {
  it('serves health checks', async () => {
    const baseUrl = await startServer();

    const response = await fetch(`${baseUrl}/health`);

    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(await readJson(response)).toEqual({ status: 'ok' });
  });

  it('serves CORS preflight for browser API clients', async () => {
    const baseUrl = await startServer();

    const response = await fetch(`${baseUrl}/sessions/example/actions`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('allow')).toBe('POST');
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('access-control-allow-methods')).toContain('POST');
    expect(response.headers.get('access-control-allow-headers')).toContain('Content-Type');
  });

  it('creates, reads, saves, loads, and deletes a session', async () => {
    const baseUrl = await startServer();
    const createResponse = await fetch(`${baseUrl}/sessions`, { method: 'POST' });
    const created = await readJson<{ sessionId: string; snapshot: { version: number; debug?: unknown } }>(createResponse);

    expect(createResponse.status).toBe(201);
    expect(created.sessionId).toEqual(expect.any(String));
    expect(created.snapshot.version).toBe(1);
    expect(created.snapshot.debug).toBeUndefined();

    const stateResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/state?debug=true`);
    const state = await readJson<{ version: number; debug?: unknown }>(stateResponse);

    expect(stateResponse.status).toBe(200);
    expect(state.version).toBe(1);
    expect(state.debug).toBeDefined();

    const saveResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/save`);
    const saveBlob = await readJson<Record<string, unknown>>(saveResponse);

    expect(saveResponse.status).toBe(200);
    expect(saveBlob.sessionId).toBe(created.sessionId);
    expect(saveBlob.schemaVersion).toBe(1);

    const loadResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/load`, {
      method: 'POST',
      body: JSON.stringify(saveBlob)
    });
    const loaded = await readJson<{ version: number; options: unknown[]; snapshot?: unknown }>(loadResponse);

    expect(loadResponse.status).toBe(200);
    expect(loaded.version).toBe(2);
    expect(loaded.options).toEqual(expect.any(Array));
    expect(loaded.snapshot).toBeUndefined();

    const deleteResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}`, { method: 'DELETE' });
    expect(deleteResponse.status).toBe(204);
    expect(await deleteResponse.text()).toBe('');

    const missingResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/state`);
    expect(missingResponse.status).toBe(404);
  });

  it('lists active sessions for external benchmark monitors', async () => {
    const baseUrl = await startServer();
    const first = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const second = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));

    const listResponse = await fetch(`${baseUrl}/sessions`);
    const listed = await readJson<{
      sessions: Array<{ sessionId: string; createdAt: string; lastActivityAt: string }>;
    }>(listResponse);

    expect(listResponse.status).toBe(200);
    expect(listed.sessions.map((session) => session.sessionId).sort()).toEqual([first.sessionId, second.sessionId].sort());
    expect(listed.sessions[0]?.createdAt).toEqual(expect.any(String));
    expect(listed.sessions[0]?.lastActivityAt).toEqual(expect.any(String));
  });

  it('handles semantic actions with version checks', async () => {
    const baseUrl = await startServer();
    const createResponse = await fetch(`${baseUrl}/sessions`, { method: 'POST' });
    const created = await readJson<{ sessionId: string; snapshot: { version: number; options: Array<{ id: string; enabled: boolean }> } }>(createResponse);
    const action = created.snapshot.options.find((option) => option.enabled);

    expect(action).toBeDefined();

    const invalidResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ version: created.snapshot.version, actionId: 'missing' })
    });
    expect(invalidResponse.status).toBe(400);

    const staleResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ version: 0, actionId: action!.id })
    });
    expect(staleResponse.status).toBe(409);

    const actionResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ version: created.snapshot.version, actionId: action!.id })
    });
    const result = await readJson<{ success: boolean; newVersion: number; snapshot: { version: number } }>(actionResponse);

    expect(actionResponse.status).toBe(200);
    expect(result.success).toBe(true);
    expect(result.newVersion).toBe(2);
    expect(result.snapshot.version).toBe(2);
  });

  it('executes semantic door navigation through the API', async () => {
    const baseUrl = await startServer();
    const createResponse = await fetch(`${baseUrl}/sessions`, { method: 'POST' });
    const created = await readJson<{ sessionId: string; snapshot: { version: number; options: Array<{ id: string; label: string; enabled: boolean }> } }>(createResponse);
    const initialStateResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/state?debug=true`);
    const initialState = await readJson<{ debug?: { party?: unknown[] } }>(initialStateResponse);
    const enterHouse = created.snapshot.options.find((option) => option.enabled && option.label === 'Enter Pallet Town Players House 1f');

    expect(initialState.debug?.party).toEqual([]);
    expect(enterHouse).toBeDefined();

    const actionResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ version: created.snapshot.version, actionId: enterHouse!.id })
    });

    expect(actionResponse.status).toBe(200);

    const stateResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/state?debug=true`);
    const state = await readJson<{ version: number; options: Array<{ id: string; label: string; enabled: boolean }>; debug?: { mapId?: string; party?: unknown[] } }>(stateResponse);

    expect(state.debug?.mapId).toBe('MAP_PALLET_TOWN_PLAYERS_HOUSE_1F');
    expect(state.debug?.party).toEqual([]);

    const exitHouse = state.options.find((option) => option.enabled && option.label === 'Exit to Pallet Town');
    expect(exitHouse).toBeDefined();

    const exitResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ version: state.version, actionId: exitHouse!.id })
    });

    expect(exitResponse.status).toBe(200);

    const exitedStateResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/state?debug=true`);
    const exitedState = await readJson<{ version: number; options: Array<{ id: string; label: string; enabled: boolean }>; debug?: { mapId?: string } }>(exitedStateResponse);

    expect(exitedState.debug?.mapId).toBe('MAP_PALLET_TOWN');

    const exitNorth = exitedState.options.find((option) => option.enabled && option.label === 'Exit north to Route1');
    expect(exitNorth).toBeDefined();

    const routeResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ version: exitedState.version, actionId: exitNorth!.id })
    });

    expect(routeResponse.status).toBe(200);

    const routeStateResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/state?debug=true`);
    const routeState = await readJson<{ mode: string; debug?: { mapId?: string; internal?: { lastScriptId?: string | null } } }>(routeStateResponse);

    expect(routeState.debug?.mapId).toBe('MAP_PALLET_TOWN');
    expect(routeState.mode).toBe('script');
    expect(routeState.debug?.internal?.lastScriptId).toBe('PalletTown_EventScript_OakTriggerLeft');
  });

  it('returns exact HTTP errors for missing sessions, wrong methods, bad JSON, and oversized bodies', async () => {
    const baseUrl = await startServer();

    const notFoundResponse = await fetch(`${baseUrl}/sessions/unknown/state`);
    expect(notFoundResponse.status).toBe(404);

    const wrongMethodResponse = await fetch(`${baseUrl}/sessions`, { method: 'PUT' });
    expect(wrongMethodResponse.status).toBe(405);
    expect(wrongMethodResponse.headers.get('allow')).toBe('GET, POST');

    const createResponse = await fetch(`${baseUrl}/sessions`, { method: 'POST' });
    const created = await readJson<{ sessionId: string }>(createResponse);

    const badJsonResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/actions`, {
      method: 'POST',
      body: '{'
    });
    expect(badJsonResponse.status).toBe(400);

    const oversizedResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ version: 1, actionId: 'wait', padding: 'x'.repeat(1024 * 1024) })
    });
    expect(oversizedResponse.status).toBe(413);
  });

  it('keeps multiple sessions isolated', async () => {
    const baseUrl = await startServer();
    const first = await readJson<{ sessionId: string; snapshot: { version: number } }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const second = await readJson<{ sessionId: string; snapshot: { version: number; options: Array<{ id: string; enabled: boolean }> } }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const firstStateBefore = await readJson<{ options: Array<{ id: string; enabled: boolean }> }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/state`));
    const firstAction = firstStateBefore.options.find((option) => option.enabled);

    expect(firstAction).toBeDefined();

    await fetch(`${baseUrl}/sessions/${first.sessionId}/actions`, {
      method: 'POST',
      body: JSON.stringify({ version: first.snapshot.version, actionId: firstAction!.id })
    });

    const firstState = await readJson<{ version: number }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/state`));
    const secondState = await readJson<{ version: number }>(await fetch(`${baseUrl}/sessions/${second.sessionId}/state`));

    expect(first.sessionId).not.toBe(second.sessionId);
    expect(firstState.version).toBe(2);
    expect(secondState.version).toBe(1);
  });

  it('pairs text API sessions for link multiplayer readiness and cancel monitoring', async () => {
    const sessionManager = new SessionManager();
    const baseUrl = await startServer(sessionManager);
    const first = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const second = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const request = { roomId: 'api-room-1', activity: 'singleBattle', transport: 'cable' };

    const firstOpenResponse = await fetch(`${baseUrl}/sessions/${first.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(request)
    });
    const secondOpenResponse = await fetch(`${baseUrl}/sessions/${second.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(request)
    });
    const firstOpen = await readJson<{ sessionId: string; status: string; playerCount: number }>(firstOpenResponse);
    const secondOpen = await readJson<{ sessionId: string; status: string; playerCount: number; remoteTrainerNames: string[] }>(secondOpenResponse);

    expect(firstOpenResponse.status).toBe(200);
    expect(secondOpenResponse.status).toBe(200);
    expect(firstOpen.sessionId).toBe('cable:singleBattle:api-room-1');
    expect(firstOpen.status).toBe('waiting');
    expect(secondOpen.status).toBe('readyToConfirm');
    expect(secondOpen.playerCount).toBe(2);
    expect(secondOpen.remoteTrainerNames).toContain('PLAYER');

    const encodedLinkId = encodeURIComponent(firstOpen.sessionId);
    const firstStatus = await readJson<{ status: string; playerCount: number; readyCount: number }>(
      await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${encodedLinkId}`)
    );

    expect(firstStatus.status).toBe('readyToConfirm');
    expect(firstStatus.playerCount).toBe(2);
    expect(firstStatus.readyCount).toBe(0);

    const firstReady = await readJson<{ status: string; readyCount: number }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${encodedLinkId}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready: true })
    }));
    const secondReady = await readJson<{ status: string; readyCount: number }>(await fetch(`${baseUrl}/sessions/${second.sessionId}/link/${encodedLinkId}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready: true })
    }));
    const established = await readJson<{ status: string; readyCount: number }>(
      await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${encodedLinkId}`)
    );

    expect(firstReady.status).toBe('readyToConfirm');
    expect(secondReady.status).toBe('established');
    expect(established.status).toBe('established');
    expect(established.readyCount).toBe(2);

    const cancelResponse = await fetch(`${baseUrl}/sessions/${second.sessionId}/link/${encodedLinkId}/cancel`, { method: 'POST' });
    const canceled = await readJson<{ status: string }>(cancelResponse);

    expect(cancelResponse.status).toBe(200);
    expect(canceled.status).toBe('canceled');

    const battleRequest = { roomId: 'api-battle-room-1', activity: 'singleBattle', transport: 'cable' };
    const battleOpen = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(battleRequest)
    }));
    await fetch(`${baseUrl}/sessions/${second.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(battleRequest)
    });
    const battleLinkId = encodeURIComponent(battleOpen.sessionId);
    await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${battleLinkId}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready: true })
    });
    await fetch(`${baseUrl}/sessions/${second.sessionId}/link/${battleLinkId}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready: true })
    });
    const battleResultResponse = await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${battleLinkId}/battle-result`, {
      method: 'POST',
      body: JSON.stringify({ outcome: 'win', remoteSessionId: second.sessionId })
    });
    const battleResult = await readJson<{ status: string; stats: { wins: number; losses: number; draws: number } }>(battleResultResponse);

    expect(battleResultResponse.status).toBe(200);
    expect(battleResult.status).toBe('recorded');
    expect(battleResult.stats).toEqual({ wins: 1, losses: 0, draws: 0 });
    expect(sessionManager.getSession(second.sessionId)!.gameSession.getRuntimeState().scriptRuntime.gameStats.GAME_STAT_LINK_BATTLE_LOSSES).toBe(1);

    const firstRuntime = sessionManager.getSession(first.sessionId)!.gameSession.getRuntimeState().scriptRuntime;
    const secondRuntime = sessionManager.getSession(second.sessionId)!.gameSession.getRuntimeState().scriptRuntime;
    firstRuntime.party.splice(0, firstRuntime.party.length, ...createDefaultParty());
    secondRuntime.party.splice(0, secondRuntime.party.length, ...createDefaultParty());
    const tradeRequest = { roomId: 'api-trade-room-1', activity: 'trade', transport: 'cable' };
    const firstTradeOpen = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(tradeRequest)
    }));
    await fetch(`${baseUrl}/sessions/${second.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(tradeRequest)
    });
    const tradeLinkId = encodeURIComponent(firstTradeOpen.sessionId);
    await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${tradeLinkId}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready: true })
    });
    await fetch(`${baseUrl}/sessions/${second.sessionId}/link/${tradeLinkId}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready: true })
    });
    firstRuntime.party[0].species = 'CHARMANDER';
    secondRuntime.party[1].species = 'SQUIRTLE';
    const tradeResponse = await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${tradeLinkId}/trade`, {
      method: 'POST',
      body: JSON.stringify({ remoteSessionId: second.sessionId, localPartyIndex: 0, remotePartyIndex: 1 })
    });
    const trade = await readJson<{ status: string; localReceivedSpecies: string; remoteReceivedSpecies: string }>(tradeResponse);

    expect(tradeResponse.status).toBe(200);
    expect(trade.status).toBe('completed');
    expect(trade.localReceivedSpecies).toBe('SQUIRTLE');
    expect(trade.remoteReceivedSpecies).toBe('CHARMANDER');
    expect(firstRuntime.party[0].species).toBe('SQUIRTLE');
    expect(secondRuntime.party[1].species).toBe('CHARMANDER');
    expect(firstRuntime.pokedex.caughtSpecies).toContain('SQUIRTLE');
    expect(secondRuntime.pokedex.caughtSpecies).toContain('CHARMANDER');

    const unionRequest = { roomId: 'api-union-room-1', activity: 'unionRoom', transport: 'wireless' };
    const unionOpen = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(unionRequest)
    }));
    await fetch(`${baseUrl}/sessions/${second.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(unionRequest)
    });
    const unionLinkId = encodeURIComponent(unionOpen.sessionId);
    await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${unionLinkId}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready: true })
    });
    await fetch(`${baseUrl}/sessions/${second.sessionId}/link/${unionLinkId}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready: true })
    });
    const unionResponse = await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${unionLinkId}/union-room`, {
      method: 'POST',
      body: JSON.stringify({ interaction: 'trainerCard' })
    });
    const union = await readJson<{ status: string; interaction: string; interactionCount: number }>(unionResponse);

    expect(unionResponse.status).toBe(200);
    expect(union).toEqual({ status: 'recorded', interaction: 'trainerCard', interactionCount: 1 });
    expect(firstRuntime.newGame.unionRoomRegisteredTextsInitialized).toBe(true);
  });

  it('transfers Mystery Gift and e-Reader payloads through text API link sessions', async () => {
    const baseUrl = await startServer();
    const first = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const second = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));

    const giftRequest = { roomId: 'gift-room-1', activity: 'mysteryGift', transport: 'wireless' };
    const firstGiftOpen = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(giftRequest)
    }));
    await fetch(`${baseUrl}/sessions/${second.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(giftRequest)
    });
    const giftLinkId = encodeURIComponent(firstGiftOpen.sessionId);
    const wonderCard = { kind: 'wonderCard', id: 'aurora-ticket', title: 'Aurora Ticket' };

    const sentGift = await readJson<{ status: string; receivedPayload: unknown }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${giftLinkId}/mystery-gift`, {
      method: 'POST',
      body: JSON.stringify({ payload: wonderCard })
    }));
    const receivedGift = await readJson<{ status: string; receivedPayload: typeof wonderCard }>(await fetch(`${baseUrl}/sessions/${second.sessionId}/link/${giftLinkId}/mystery-gift`, {
      method: 'POST',
      body: JSON.stringify({})
    }));

    expect(sentGift.status).toBe('waiting');
    expect(sentGift.receivedPayload).toBeNull();
    expect(receivedGift.status).toBe('received');
    expect(receivedGift.receivedPayload).toEqual(wonderCard);

    const eReaderRequest = { roomId: 'ecard-room-1', activity: 'eReader', transport: 'eReader' };
    const firstEReaderOpen = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(eReaderRequest)
    }));
    await fetch(`${baseUrl}/sessions/${second.sessionId}/link`, {
      method: 'POST',
      body: JSON.stringify(eReaderRequest)
    });
    const eReaderLinkId = encodeURIComponent(firstEReaderOpen.sessionId);
    const eReaderPayload = { cardId: 'trainer-tower-test', checksum: 6, words: [1, 2, 3] };

    const sentCard = await readJson<{ status: string; payload: typeof eReaderPayload }>(await fetch(`${baseUrl}/sessions/${first.sessionId}/link/${eReaderLinkId}/e-reader`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'send', payload: eReaderPayload })
    }));
    const receivedCard = await readJson<{ status: string; payload: typeof eReaderPayload }>(await fetch(`${baseUrl}/sessions/${second.sessionId}/link/${eReaderLinkId}/e-reader`, {
      method: 'POST',
      body: JSON.stringify({ mode: 'recv' })
    }));

    expect(sentCard.status).toBe('sent');
    expect(sentCard.payload).toEqual(eReaderPayload);
    expect(receivedCard.status).toBe('received');
    expect(receivedCard.payload).toEqual(eReaderPayload);
  });

  it('plays Celadon Game Corner slot rounds through semantic casino API actions', async () => {
    const sessionManager = new SessionManager();
    const baseUrl = await startServer(sessionManager);
    const created = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const session = sessionManager.getSession(created.sessionId);

    expect(session).toBeDefined();
    setCoins(session!.gameSession.getRuntimeState().scriptRuntime, 10);

    const response = await fetch(`${baseUrl}/sessions/${created.sessionId}/casino/slots/play`, {
      method: 'POST',
      body: JSON.stringify({ bet: 3, reelPositions: [0, 0, 0] })
    });
    const result = await readJson<{
      coinsBefore: number;
      coinsAfter: number;
      bet: number;
      payout: number;
      reelPositions: number[];
      visibleIcons: number[][];
      winLines: number[];
      message: string;
    }>(response);

    expect(response.status).toBe(200);
    expect(result.coinsBefore).toBe(10);
    expect(result.bet).toBe(3);
    expect(result.reelPositions).toEqual([0, 0, 0]);
    expect(result.visibleIcons).toHaveLength(3);
    expect(result.winLines).toEqual(expect.any(Array));
    expect(result.coinsAfter).toBe(10 - 3 + result.payout);
    expect(result.message).toEqual(expect.any(String));
    expect(getCoins(session!.gameSession.getRuntimeState().scriptRuntime)).toBe(result.coinsAfter);

    setCoins(session!.gameSession.getRuntimeState().scriptRuntime, 0);
    const insufficientCoins = await fetch(`${baseUrl}/sessions/${created.sessionId}/casino/slots/play`, {
      method: 'POST',
      body: JSON.stringify({ bet: 3, reelPositions: [0, 0, 0] })
    });

    expect(insufficientCoins.status).toBe(400);
  });

  it('lists and redeems Celadon Game Corner prizes through semantic casino API actions', async () => {
    const sessionManager = new SessionManager();
    const baseUrl = await startServer(sessionManager);
    const created = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const session = sessionManager.getSession(created.sessionId);

    expect(session).toBeDefined();
    setCoins(session!.gameSession.getRuntimeState().scriptRuntime, 9999);

    const listResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/casino/prizes`);
    const listed = await readJson<{ prizes: Array<{ id: string; kind: string; cost: number; itemId?: string; species?: string }> }>(listResponse);

    expect(listResponse.status).toBe(200);
    expect(listed.prizes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'tm13', kind: 'item', itemId: 'ITEM_TM13', cost: 4000 }),
      expect.objectContaining({ id: 'abra', kind: 'pokemon', species: 'ABRA', cost: 180 })
    ]));

    const tmResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/casino/prizes/redeem`, {
      method: 'POST',
      body: JSON.stringify({ prizeId: 'tm13' })
    });
    const tmResult = await readJson<{ success: boolean; coinsBefore: number; coinsAfter: number; prize: { itemId: string } }>(tmResponse);

    expect(tmResponse.status).toBe(200);
    expect(tmResult.success).toBe(true);
    expect(tmResult.coinsBefore).toBe(9999);
    expect(tmResult.coinsAfter).toBe(5999);
    expect(tmResult.prize.itemId).toBe('ITEM_TM13');
    expect(getBagQuantity(session!.gameSession.getRuntimeState().scriptRuntime.bag, 'ITEM_TM13')).toBe(1);

    const partyBefore = session!.gameSession.getRuntimeState().scriptRuntime.party.length;
    const monResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/casino/prizes/redeem`, {
      method: 'POST',
      body: JSON.stringify({ prizeId: 'abra' })
    });
    const monResult = await readJson<{ success: boolean; coinsBefore: number; coinsAfter: number; prize: { species: string; level: number } }>(monResponse);
    const runtime = session!.gameSession.getRuntimeState().scriptRuntime;

    expect(monResponse.status).toBe(200);
    expect(monResult.success).toBe(true);
    expect(monResult.coinsBefore).toBe(5999);
    expect(monResult.coinsAfter).toBe(5819);
    expect(monResult.prize).toEqual(expect.objectContaining({ species: 'ABRA', level: 9 }));
    expect(runtime.party).toHaveLength(partyBefore + 1);
    expect(runtime.party.at(-1)?.species).toBe('ABRA');
    expect(runtime.pokedex.caughtSpecies).toContain('ABRA');

    setCoins(runtime, 0);
    const insufficientCoins = await fetch(`${baseUrl}/sessions/${created.sessionId}/casino/prizes/redeem`, {
      method: 'POST',
      body: JSON.stringify({ prizeId: 'porygon' })
    });

    expect(insufficientCoins.status).toBe(400);
  });

  it('exposes Teachy TV lessons as text API playback', async () => {
    const baseUrl = await startServer();
    const created = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));

    const listResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/teachy-tv`);
    const listed = await readJson<{ lessons: Array<{ id: string; label: string; scriptIndex: number }> }>(listResponse);

    expect(listResponse.status).toBe(200);
    expect(listed.lessons).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'battle', label: 'Teach me how to battle.' }),
      expect.objectContaining({ id: 'catching', label: 'I want to catch POKéMON.' })
    ]));

    const playbackResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/teachy-tv/catching`);
    const playback = await readJson<{ lesson: { id: string }; segments: string[]; text: string }>(playbackResponse);

    expect(playbackResponse.status).toBe(200);
    expect(playback.lesson.id).toBe('catching');
    expect(playback.segments.length).toBeGreaterThanOrEqual(3);
    expect(playback.segments[0]).toContain('HELLO, TRAINERS!');
    expect(playback.text).toContain('catch POKéMON');
    expect(playback.text).not.toMatch(/\\p|\\n|\{[A-Z_]+/u);

    const missingResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/teachy-tv/not-a-lesson`);
    expect(missingResponse.status).toBe(404);
  });

  it('plays implemented multiplayer minigame flows through semantic text API endpoints', async () => {
    const sessionManager = new SessionManager();
    const baseUrl = await startServer(sessionManager);
    const created = await readJson<{ sessionId: string }>(await fetch(`${baseUrl}/sessions`, { method: 'POST' }));
    const session = sessionManager.getSession(created.sessionId);

    expect(session).toBeDefined();

    const jumpResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/minigames/pokemon-jump/play`, {
      method: 'POST',
      body: JSON.stringify({ score: 8000, jumpsInRow: 42, excellentsInRow: 5, randomValue: 0 })
    });
    const jump = await readJson<{
      score: number;
      jumpsInRow: number;
      recordUpdated: boolean;
      prize: { awarded: boolean; itemId: string | null; quantity: number };
    }>(jumpResponse);

    expect(jumpResponse.status).toBe(200);
    expect(jump.score).toBe(8000);
    expect(jump.jumpsInRow).toBe(42);
    expect(jump.recordUpdated).toBe(true);
    expect(jump.prize.awarded).toBe(true);
    expect(jump.prize.quantity).toBeGreaterThan(0);
    expect(jump.prize.itemId).toEqual(expect.any(String));
    expect(getBagQuantity(session!.gameSession.getRuntimeState().scriptRuntime.bag, jump.prize.itemId!)).toBe(jump.prize.quantity);

    const dodrioResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/minigames/dodrio-berry-picking/play`, {
      method: 'POST',
      body: JSON.stringify({ blueBerries: 100, greenBerries: 50, goldBerries: 20, players: 1 })
    });
    const dodrio = await readJson<{
      score: number;
      berriesPicked: number;
      recordUpdated: boolean;
      prize: { awarded: boolean; rawItemId: number | null; itemId: string | null; quantity: number };
    }>(dodrioResponse);

    expect(dodrioResponse.status).toBe(200);
    expect(dodrio.score).toBe(3500);
    expect(dodrio.berriesPicked).toBe(170);
    expect(dodrio.recordUpdated).toBe(true);
    expect(dodrio.prize.awarded).toBe(true);
    expect(dodrio.prize.rawItemId).toEqual(expect.any(Number));
    expect(dodrio.prize.itemId).toEqual(expect.any(String));
    expect(dodrio.prize.quantity).toBe(1);
    expect(getBagQuantity(session!.gameSession.getRuntimeState().scriptRuntime.bag, dodrio.prize.itemId!)).toBe(1);

    expect(addBagItem(session!.gameSession.getRuntimeState().scriptRuntime.bag, 'ITEM_CHERI_BERRY', 1)).toBe(true);
    const berryCrushResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/minigames/berry-crush/play`, {
      method: 'POST',
      body: JSON.stringify({
        berryItemId: 'ITEM_CHERI_BERRY',
        players: 2,
        timeFrames: 600,
        totalAPresses: 100,
        powder: 20,
        bigSparkles: 3,
        bigSparkleChecks: 4,
        playerPresses: [4, 8],
        playerPressFrames: [300, 600],
        randomPageId: 2
      })
    });
    const berryCrush = await readJson<{
      berryConsumed: boolean;
      powderBefore: number;
      powderAwarded: number;
      powderAfter: number;
      noRoomForPowder: boolean;
      silkiness: number;
      rankings: { presses: number[]; bonus: number[] };
    }>(berryCrushResponse);

    expect(berryCrushResponse.status).toBe(200);
    expect(berryCrush.berryConsumed).toBe(true);
    expect(berryCrush.powderBefore).toBe(0);
    expect(berryCrush.powderAwarded).toBe(34);
    expect(berryCrush.powderAfter).toBe(34);
    expect(berryCrush.noRoomForPowder).toBe(false);
    expect(berryCrush.silkiness).toBe(87);
    expect(berryCrush.rankings.presses).toEqual([1, 0]);
    expect(getBagQuantity(session!.gameSession.getRuntimeState().scriptRuntime.bag, 'ITEM_CHERI_BERRY')).toBe(0);
    expect(getBerryPowder(session!.gameSession.getRuntimeState().scriptRuntime)).toBe(34);

    const missingBerryResponse = await fetch(`${baseUrl}/sessions/${created.sessionId}/minigames/berry-crush/play`, {
      method: 'POST',
      body: JSON.stringify({ berryItemId: 'ITEM_CHERI_BERRY', players: 2 })
    });

    expect(missingBerryResponse.status).toBe(400);
  });
});
