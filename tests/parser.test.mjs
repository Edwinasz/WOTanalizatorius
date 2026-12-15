import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  Blowfish,
  WOT_BLOWFISH_KEY,
  encryptWotReplayStream,
  decryptWotReplayStream,
} from '../js/parser/blowfish.js';
import { unpickle, findAndUnpickle } from '../js/parser/pickle.js';
import {
  resolveMapInfo,
  worldToNorm,
  normToWorld,
  worldToGridCell,
} from '../js/data/maps.js';
import {
  WOT_REPLAY_MAGIC,
  deflateZlib,
  parseWotReplay,
  getBattleStateAt,
  inferVehicleClass,
  refineGuessedClasses,
} from '../js/parser/wotreplayParser.js';
import { createDemoBattle } from '../js/data/demoBattle.js';
import { evaluateBattleCoach } from '../js/analytics/aiCoach.js';

function hexToBytes(hex) {
  const clean = hex.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes) {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ============================================================================
// 1. Blowfish Official Bruce Schneier Test Vectors
// ============================================================================
test('Blowfish matches official Bruce Schneier test vectors', () => {
  // Vector 1: key = "abcdefghijklmnopqrstuvwxyz", pt = "BLOWFISH" -> 324ed0fef413a203
  const bf1 = new Blowfish('abcdefghijklmnopqrstuvwxyz');
  const pt1 = new TextEncoder().encode('BLOWFISH');
  const ct1 = bf1.encryptBlock(pt1);
  assert.equal(bytesToHex(ct1), '324ed0fef413a203');
  const dec1 = bf1.decryptBlock(ct1);
  assert.equal(new TextDecoder().decode(dec1), 'BLOWFISH');

  // Vector 2: key = 0000000000000000, pt = 0000000000000000 -> 4ef997456198dd78
  const bf2 = new Blowfish(hexToBytes('0000000000000000'));
  const ct2 = bf2.encryptBlock(hexToBytes('0000000000000000'));
  assert.equal(bytesToHex(ct2), '4ef997456198dd78');
  assert.equal(bytesToHex(bf2.decryptBlock(ct2)), '0000000000000000');

  // Vector 3: key = FEDCBA9876543210, pt = 0123456789ABCDEF -> 0aceab0fc6a0a28d
  const bf3 = new Blowfish(hexToBytes('fedcba9876543210'));
  const ct3 = bf3.encryptBlock(hexToBytes('0123456789abcdef'));
  assert.equal(bytesToHex(ct3), '0aceab0fc6a0a28d');
  assert.equal(bytesToHex(bf3.decryptBlock(ct3)), '0123456789abcdef');
});

test('WoT custom Blowfish chaining encrypt/decrypt round-trip', () => {
  const sample = new Uint8Array(40);
  for (let i = 0; i < sample.length; i++) sample[i] = (i * 37 + 13) & 0xff;
  const encrypted = encryptWotReplayStream(sample, { key: WOT_BLOWFISH_KEY });
  // Ensure ciphertext differs from plaintext
  assert.notDeepEqual(encrypted, sample);
  const decrypted = decryptWotReplayStream(encrypted, { key: WOT_BLOWFISH_KEY });
  assert.deepEqual(decrypted, sample);
});

// ============================================================================
// 2. Python Pickle Protocol 2 Decoder
// ============================================================================
test('Python Pickle v2 decoder handles WoT ArenaUpdate tuples and dicts', () => {
  // Pickle v2 for tuple: (1001, 2002, 0, 1) -> UPDATE_VEHICLE_KILLED
  // \x80\x02 ( M \xe9\x03 M \xd2\x07 K\x00 K\x01 t .
  const killPickle = new Uint8Array([
    0x80, 0x02,
    0x28,
    0x4d, 0xe9, 0x03, // 1001
    0x4d, 0xd2, 0x07, // 2002
    0x4b, 0x00,       // 0
    0x4b, 0x01,       // 1
    0x74,             // TUPLE
    0x2e,             // STOP
  ]);
  const resKill = unpickle(killPickle);
  assert.deepEqual(resKill.value, [1001, 2002, 0, 1]);

  // Pickle v2 for dict: { 1001: (125.5, -240.25) } -> UPDATE_POSITIONS
  const buf = [];
  buf.push(0x80, 0x02, 0x7d, 0x28); // PROTO 2, EMPTY_DICT, MARK
  buf.push(0x4d, 0xe9, 0x03); // key 1001
  // tuple2 of two IEEE754 BE floats
  const fBuf = new ArrayBuffer(16);
  const fv = new DataView(fBuf);
  fv.setFloat64(0, 125.5, false);
  fv.setFloat64(8, -240.25, false);
  const fBytes = new Uint8Array(fBuf);
  buf.push(0x47, ...fBytes.slice(0, 8));
  buf.push(0x47, ...fBytes.slice(8, 16));
  buf.push(0x86); // TUPLE2
  buf.push(0x75, 0x2e); // SETITEMS, STOP

  const resPos = unpickle(new Uint8Array(buf));
  assert.deepEqual(resPos.value, { '1001': [125.5, -240.25] });

  // Scanning embedded pickle after 8-byte prefix
  const wrapped = new Uint8Array(8 + killPickle.length);
  wrapped.set([0x11, 0x22, 0x33, 0x44, 0x06, 0x00, 0x00, 0x00], 0);
  wrapped.set(killPickle, 8);
  const found = findAndUnpickle(wrapped);
  assert.ok(found);
  assert.equal(found.offset, 8);
  assert.deepEqual(found.value, [1001, 2002, 0, 1]);
});

// ============================================================================
// 3. Map Bounds & WoT Coordinate / Grid Projection
// ============================================================================
test('World-to-Minimap projection and WoT A1-K0 grid (skipping I)', () => {
  const map = resolveMapInfo('05_prohorovka');
  assert.equal(map.nameEn, 'Prokhorovka');
  assert.equal(map.sizeMeters, 1000);

  // Top-left (North-West: x=-490, z=490) -> A1
  assert.equal(worldToGridCell(-490, 490, map.bounds), 'A1');
  // Top-right (North-East: x=490, z=490) -> A0
  assert.equal(worldToGridCell(490, 490, map.bounds), 'A0');
  // Bottom-left (South-West: x=-490, z=-490) -> K1
  assert.equal(worldToGridCell(-490, -490, map.bounds), 'K1');
  // Bottom-right (South-East: x=490, z=-490) -> K0
  assert.equal(worldToGridCell(490, -490, map.bounds), 'K0');
  // Row 9 (index 8) should be 'J', NOT 'I'
  assert.equal(worldToGridCell(-490, -350, map.bounds), 'J1');

  // Round-trip norm <-> world
  const norm = worldToNorm(123, -345, map.bounds);
  const back = normToWorld(norm.nx, norm.ny, map.bounds);
  assert.ok(Math.abs(back.x - 123) < 1e-6);
  assert.ok(Math.abs(back.z - -345) < 1e-6);
});

// ============================================================================
// 4. Full End-to-End Synthetic .wotreplay Binary Round-Trip Test
// ============================================================================
function buildPacket(type, clock, payloadBytes) {
  const buf = new Uint8Array(12 + payloadBytes.length);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, payloadBytes.length, true);
  dv.setUint32(4, type, true);
  dv.setFloat32(8, clock, true);
  buf.set(payloadBytes, 12);
  return buf;
}

function buildPositionPayload(entityId, x, y, z, yaw) {
  const buf = new Uint8Array(48);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, entityId, true);
  dv.setUint32(4, 1, true); // spaceId
  dv.setUint32(8, entityId, true); // vehicleId
  dv.setFloat32(12, x, true);
  dv.setFloat32(16, y, true);
  dv.setFloat32(20, z, true);
  dv.setFloat32(36, yaw, true);
  return buf;
}

function buildHealthMethodPayload(victimId, newHp, attackerId) {
  const buf = new Uint8Array(21);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, victimId, true);
  dv.setUint32(4, 0x05, true); // methodId
  dv.setUint32(8, 9, true); // argSize
  dv.setInt16(12, newHp, true);
  dv.setUint32(14, attackerId, true);
  dv.setUint8(18, 0);
  return buf;
}

function concatBytes(arrays) {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

test('End-to-end synthetic .wotreplay binary file parses positions, HP, kills, and scoreboard', async () => {
  const block0 = {
    mapName: '05_prohorovka',
    mapDisplayName: 'Prokhorovka',
    gameplayID: 'ctf',
    battleType: 1,
    clientVersionFromExe: '1.28.0.0',
    dateTime: '15.12.2026 16:00:00',
    playerName: 'CommanderLT',
    playerVehicle: 'ussr-R45_IS-7',
    regionCode: 'EU',
    vehicles: {
      '1001': {
        name: 'CommanderLT',
        clanAbbrev: 'LTU',
        team: 1,
        vehicleType: 'ussr:R45_IS-7',
        maxHealth: 2400,
      },
      '2002': {
        name: 'EnemySniper',
        clanAbbrev: 'RED',
        team: 2,
        vehicleType: 'germany:G121_Grille_15_L63',
        maxHealth: 1800,
      },
    },
  };

  const block1 = [
    {
      common: { duration: 120, winnerTeam: 1, finishReason: 1 },
      vehicles: {
        '1001': {
          damageDealt: 1800,
          damageAssistedRadio: 450,
          damageBlockedByArmor: 900,
          kills: 1,
          shots: 4,
          directHits: 4,
          piercings: 4,
          health: 1950,
          maxHealth: 2400,
          deathReason: -1,
          xp: 1420,
        },
        '2002': {
          damageDealt: 450,
          kills: 0,
          shots: 2,
          directHits: 1,
          piercings: 1,
          health: 0,
          maxHealth: 1800,
          deathReason: 0,
          killerID: 1001,
          lifeTime: 90,
          xp: 310,
        },
      },
    },
    block0.vehicles,
  ];

  // Build BigWorld binary packets
  // 1) Ally 1001 moves from (-100, 300) at t=10 to (100, 100) at t=50
  const p1 = buildPacket(0x0a, 10.0, buildPositionPayload(1001, -100, 10, 300, 0.5));
  const p2 = buildPacket(0x0a, 50.0, buildPositionPayload(1001, 100, 12, 100, 1.5));
  // 2) Enemy 2002 spotted at (50, -200) at t=25
  const p3 = buildPacket(0x0a, 25.0, buildPositionPayload(2002, 50, 8, -200, -1.0));
  // 3) Enemy 2002 takes damage down to 1200 HP from Ally 1001 at t=30
  const p4 = buildPacket(0x08, 30.0, buildHealthMethodPayload(2002, 1200, 1001));
  // 4) Enemy 2002 killed by Ally 1001 via pickled ArenaUpdate (0x21) at t=90
  const killPickle = new Uint8Array([
    0x00, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, // prefix with updateType=6
    0x80, 0x02,
    0x28,
    0x4d, 0xd2, 0x07, // victim 2002
    0x4d, 0xe9, 0x03, // killer 1001
    0x4b, 0x00,
    0x4b, 0x00,
    0x74, 0x2e,
  ]);
  const p5 = buildPacket(0x21, 90.0, killPickle);

  const rawPackets = concatBytes([p1, p2, p3, p4, p5]);
  const zlibData = await deflateZlib(rawPackets);
  const encryptedData = encryptWotReplayStream(zlibData);

  // Assemble full .wotreplay file
  const b0Bytes = new TextEncoder().encode(JSON.stringify(block0));
  const b1Bytes = new TextEncoder().encode(JSON.stringify(block1));

  const header = new Uint8Array(8);
  const hdv = new DataView(header.buffer);
  hdv.setUint32(0, WOT_REPLAY_MAGIC, true);
  hdv.setUint32(4, 2, true);

  const len0 = new Uint8Array(4);
  new DataView(len0.buffer).setUint32(0, b0Bytes.length, true);
  const len1 = new Uint8Array(4);
  new DataView(len1.buffer).setUint32(0, b1Bytes.length, true);

  const streamHeader = new Uint8Array(8);
  const sdv = new DataView(streamHeader.buffer);
  sdv.setUint32(0, rawPackets.length, true);
  sdv.setUint32(4, encryptedData.length, true);

  const wotreplayFile = concatBytes([
    header,
    len0,
    b0Bytes,
    len1,
    b1Bytes,
    streamHeader,
    encryptedData,
  ]);

  // Parse using our browser-side parser!
  const battle = await parseWotReplay(wotreplayFile, 'synthetic_prokhorovka.wotreplay');

  assert.equal(battle.meta.mapName, '05_prohorovka');
  assert.equal(battle.meta.result, 'victory');
  assert.equal(battle.meta.duration, 120);
  assert.equal(battle.vehicles.length, 2);
  assert.equal(battle.diagnostics.totalPackets, 5);
  assert.equal(battle.diagnostics.positionSamples, 3);
  assert.equal(battle.diagnostics.healthEvents, 1);
  assert.equal(battle.diagnostics.killEvents, 1);

  const ally = battle.vehiclesById.get(1001);
  const enemy = battle.vehiclesById.get(2002);
  assert.equal(ally.tankName, 'IS-7');
  assert.equal(ally.vehicleClass, 'heavyTank');
  assert.equal(enemy.tankName, 'Grille 15 L63');
  assert.equal(enemy.vehicleClass, 'AT-SPG');

  // Check state at t=30 (enemy took 600 damage -> 1200 HP, still alive)
  const state30 = getBattleStateAt(battle, 30);
  assert.equal(state30.allyAlive, 1);
  assert.equal(state30.enemyAlive, 1);
  assert.equal(state30.enemyHp, 1200);
  assert.equal(state30.recentShots.length, 1);
  assert.equal(state30.recentShots[0].damage, 600);

  // Check state at t=95 (enemy killed at t=90)
  const state95 = getBattleStateAt(battle, 95);
  assert.equal(state95.allyAlive, 1);
  assert.equal(state95.enemyAlive, 0);
  assert.equal(state95.enemyHp, 0);
  assert.equal(state95.tanks.find((t) => t.id === 1001).kills, 1);
});

// ============================================================================
// 5. Real WoT 2.4.2.0 Replay Integration Test (Maus on Safe Haven)
// ============================================================================
test('Real WoT 2.4.2.0 .wotreplay file decodes positions, yaw, tracers, HP, base caps, and chat', async () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const samplePath = path.join(
    __dirname,
    '..',
    'samples',
    '20261215_0657_germany-G42_Maus_127_japort.wotreplay'
  );
  if (!fs.existsSync(samplePath)) return;

  const buf = fs.readFileSync(samplePath);
  const battle = await parseWotReplay(buf, path.basename(samplePath));

  assert.equal(battle.meta.mapName, '127_japort');
  assert.equal(battle.meta.playerName, 'ZenAim');
  assert.equal(battle.meta.playerVehicle, 'Maus');
  assert.equal(battle.meta.result, 'victory');
  assert.equal(battle.meta.duration, 806);
  assert.equal(battle.vehicles.length, 30);
  assert.equal(battle.diagnostics.warnings.length, 0);
  assert.ok(battle.diagnostics.positionSamples > 50000);
  assert.ok(battle.diagnostics.healthEvents > 100);
  assert.ok(battle.diagnostics.chatMessages >= 5);
  assert.ok(battle.baseCaptures.length > 10);
  assert.ok(battle.shots.length > 200);

  // Verify non-zero hull yaw on player's Maus (WoT 2.4.2.0 45-byte 0x0A layout)
  const playerTank = battle.vehicles.find((v) => v.isPlayer);
  assert.ok(playerTank);
  assert.ok(playerTank.positions.length > 1000);
  assert.ok(Math.abs(playerTank.positions[0].yaw) > 0.5);

  // Verify state snapshot at mid-battle (t=400s) and base cap (t=600s)
  const state400 = getBattleStateAt(battle, 400);
  assert.ok(state400.allyAlive > 0 && state400.enemyAlive > 0);
  assert.ok(state400.allyHp > 0 && state400.enemyHp > 0);

  const state600 = getBattleStateAt(battle, 600);
  assert.ok(state600.baseCap[1] > 0 || state600.baseCap[2] > 0);

  // Verify AI Coach evaluation on Real Maus replay
  const coach = evaluateBattleCoach(battle, 'lt');
  assert.ok(coach);
  assert.ok(coach.overallScore >= 8.5 && coach.overallScore <= 9.9);
  assert.equal(coach.grade, 'S');
  // Detects Taschenratte 3,255 HP trade & 8 non-penetrating hits in minuses
  assert.ok(coach.minuses.some((m) => m.title.includes('Taschenratte')));
  assert.ok(coach.minuses.some((m) => m.title.includes('nepramušti')));
  // Detects -7,963 HP team deficit & explosion/SPG pressure in external factors
  assert.ok(coach.externalFactors.some((e) => e.title.includes('7,963') || e.title.includes('7 963') || e.title.includes('-7')));
  assert.ok(coach.externalFactors.some((e) => e.title.includes('Artilerijos')));
});

test('Unknown-name artillery is classified as SPG only when both low HP and low distance, preserving low-tier tanks', () => {
  assert.equal(inferVehicleClass('germany:G61_G_E', 500), 'SPG');
  assert.equal(inferVehicleClass('ussr:R45_IS-7', 2400), 'heavyTank');

  const vehicles = [
    {
      vehicleType: 'usa:A999_Brand_New_Arty',
      maxHp: 520,
      vehicleClass: inferVehicleClass('usa:A999_Brand_New_Arty', 520),
      positions: [{ dist: 120 }],
      stats: { mileage: 120 },
    },
    {
      vehicleType: 'ussr:R999_Tier3_Unknown',
      maxHp: 380,
      vehicleClass: inferVehicleClass('ussr:R999_Tier3_Unknown', 380),
      positions: [{ dist: 1450 }],
      stats: { mileage: 1450 },
    },
  ];

  refineGuessedClasses(vehicles);
  assert.equal(vehicles[0].vehicleClass, 'SPG');
  assert.equal(vehicles[1].vehicleClass, 'mediumTank');
});

test('AI Coach detects direct artillery HP damage, stun duration, and invisible sniper damage on Demo Prokhorovka', () => {
  const demo = createDemoBattle('prokhorovka');
  const coach = evaluateBattleCoach(demo, 'lt');
  assert.ok(coach);
  assert.ok(coach.overallScore >= 1 && coach.overallScore <= 10);
  assert.ok(coach.externalFactors.some((e) => e.title.includes('Artilerijos') && e.title.includes('stun')));
  assert.ok(coach.externalFactors.some((e) => e.title.includes('neaptiktų')));
});
