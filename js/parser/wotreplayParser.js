/**
 * World of Tanks (.wotreplay) 100% browser-side parser.
 *
 * Decodes:
 *  1. Magic header (0x11323412) + JSON metadata blocks (block 0: battle setup,
 *     block 1: post-battle results & per-player scoreboard).
 *  2. Encrypted binary stream (Blowfish ECB + WoT previous-decrypted XOR chain).
 *  3. Zlib stream decompression via native DecompressionStream('deflate').
 *  4. BigWorld packet stream:
 *     - 0x0A: Entity position & hull orientation
 *     - 0x1C: Turret yaw
 *     - 0x07 / 0x08 / 0x21 / 0x20 / 0x22 / 0x23: Health updates & pickled
 *       ArenaUpdate events (UPDATE_POSITIONS, UPDATE_VEHICLE_KILLED,
 *       UPDATE_BASE_POINTS, UPDATE_BASE_CAPTURED, UPDATE_PERIOD)
 *     - 0x1F / 0x23: Battle chat messages
 *  5. Produces a unified BattleData timeline with O(log N) state lookup and
 *     smooth interpolation for 60 FPS 2D replay rendering.
 */

import { decryptWotReplayStream } from './blowfish.js';
import { findAndUnpickle, tryUnpickle } from './pickle.js';
import { resolveMapInfo } from '../data/maps.js';

export const WOT_REPLAY_MAGIC = 0x11343212;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * Known WoT vehicle class patterns for reliable icon/class inference when
 * block0 only provides `nation:code` (e.g. `ussr:R45_IS-7`).
 */
const TANK_CLASS_PATTERNS = [
  // SPGs (Artillery)
  {
    cls: 'SPG',
    re: /(G_E|GW_|GWE|Bison|Wespe|Grille(?!_15)|Hummel|M40M43|M53_M55|T92(?!_LT)|M12|M44|M37|M7_Priest|S-51|SU-14|212A|Obj261|Object_261|SU-8|SU-5|SU-26|Lorr155|BC155|Bat_Chatillon155|AMX_13F3|ConquerorGC|Conqueror_Gun|G_Tiger|G_Panther|GW_Tiger|Sturmpanzer|SU14|SU-18|SU122A|Object_212|Obj212|Lorraine155|Crusader_5inch|Bishop|Birch_Gun|Loyd_Gun|FV3805|FV207|FV304|Crusader_SP|Sexton|LefH)/i,
  },
  // Tank Destroyers (AT-SPG)
  {
    cls: 'AT-SPG',
    re: /(^|[_-])(SU-|ISU-|Obj268|Object_268|Obj263|Object_263|StuG|Jagd|Ferdinand|Waffentrager|Grille_15|Rhm(?!_Pzw)|Nashorn|Sturer|Marder|Hetzer|Dicker|Skorpion|T110E3|T110E4|T95|T30|T28|Hellcat|Wolverine|Jackson|T67|Tortoise|Badger|FV215b_183|FV4005|FV217|Executor|Charioteer|Conway|AT_|Foch|AMX_AC|S35_CA|ARL_V39|Strv_103|Strv_S1|UDES_03|Ikv|WZ-113G|WZ-120-1G|Ho[-_]Ri|Minotauro|CC-1|Vipera|Blyskawica|Grom|Kilana|SFAC|DBV|XM57|TS-5|Turtle|GSOR_1008|Ka[-_]Ri|ShPTK|SU-130PM)/i,
  },
  // Light Tanks
  {
    cls: 'lightTank',
    re: /(^|[_-])(T-100|T100_LT|LTTB|T-54_ltwt|MT-25|LT-432|Even_90|ELC|AMX_13(?!F3)|AMX_12|AMX29_Belier|EBR|Lynx|AMD|Hotchkiss|Panhard|Rhm_Pzw|RU_251|HWK|SP_I_C|VK_28|VK1602|Luchs|Manticore|GSOR3301|LHMTV|Setter|Sheridan|T49|M41|T71|Chaffee|T37|WZ-132|WZ-131|59-16|Type_64|Type_62|Senlac|M41D|T92_LT|LKPz|Squall|Selma|Blesk|Tesak)/i,
  },
  // Heavy Tanks
  {
    cls: 'heavyTank',
    re: /(^|[_-])(IS-|IS_|KV-|KV_|ST-I|ST-II|KR_1|Obj277|Object_277|Obj279|Object_279|Obj705|Object_705|Obj257|Object_257|Obj703|Object_703|Object_730|T-10|Maus|Taschenratte|E100|E-100|E75|E-75|Tiger|VK_100|VK_45|VK_72|Pz_VII|Lowe|T110E5|M103|T32|T29|T34|T57|Black_Rock|M-V-Y|M-VI-Y|M-III-Y|Super_Conqueror|Conqueror(?!GC)|Caernarvon|Churchill|Black_Prince|FV215b(?!_183)|FV4602|Chieftain|Canopener|AMX_M4|AMX_50|Fauteur|BDR|ARL_44|Somua_SM|50TP|60TP|53TP|45TP|Kranvagn|Emil|Tornvagn|VZ_55|Vz_55|Vz_63|TNH|Skoda_T_56|113|WZ-111|BZ-75|BZ-176|Type_5_Heavy|Type_4_Heavy|O-I|O-Ni|O-Ho|Rinoceronte|Progetto_C50|Bisonte|Concept_1B|AE_Phase|Renegade|Defender|703_II|S_Conqueror|M6|T1_Heavy|Bofors)/i,
  },
];

/** Returns a class if the vehicle code matches a known pattern, otherwise null. */
export function classifyByName(vehicleType) {
  const raw = String(vehicleType || '');
  for (const { cls, re } of TANK_CLASS_PATTERNS) {
    if (re.test(raw)) return cls;
  }
  return null;
}

export function inferVehicleClass(vehicleType, maxHealth = 0) {
  const byName = classifyByName(vehicleType);
  if (byName) return byName;
  if (Number(maxHealth) >= 2450) return 'heavyTank';
  return 'mediumTank';
}

/**
 * Second-pass fix for vehicles whose name was not recognised. Low HP alone is NOT
 * enough to call something artillery (tier 1-4 tanks also have 100-900 HP), so we
 * additionally require that the vehicle barely moved during the whole battle.
 */
export function refineGuessedClasses(vehicles) {
  for (const v of vehicles) {
    if (classifyByName(v.vehicleType)) continue; // trusted name match
    if (!(v.maxHp > 0 && v.maxHp <= 900)) continue;
    const lastDist = v.positions.length ? v.positions[v.positions.length - 1].dist || 0 : 0;
    const travelled = Math.max(Number(v.stats?.mileage) || 0, lastDist);
    if (travelled < 400) v.vehicleClass = 'SPG';
  }
}

const PRETTY_TANK_NAMES = {
  'G E': 'G.W. E 100',
  Leopard1: 'Leopard 1',
  'Object 730 5': 'T-10',
  'KR 1': 'KR-1',
  'Vz 55': 'Vz. 55',
  'Vz 63P': 'Vz. 63P',
  'Ho Ri 3': 'Ho-Ri 3',
};

export function formatVehicleName(vehicleType) {
  if (!vehicleType) return 'Unknown';
  const raw = String(vehicleType);
  const sepIdx = raw.indexOf(':') >= 0 ? raw.indexOf(':') : raw.indexOf('-');
  const code = sepIdx >= 0 ? raw.slice(sepIdx + 1) : raw;
  // Strip nation prefixes like R45_, G42_, A69_, F18_, GB81_, Ch19_, J16_, Cz04_, Pl15_, S11_, It08_
  const stripped = code.replace(/^(R|G|A|F|GB|Ch|J|Cz|Pl|S|It)\d+_/i, '');
  const clean = stripped.replace(/_/g, ' ').trim() || code;
  return PRETTY_TANK_NAMES[clean] || clean;
}

export function extractNation(vehicleType) {
  if (!vehicleType) return 'unknown';
  const raw = String(vehicleType);
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) return raw.slice(0, colonIdx).toLowerCase();
  const dashIdx = raw.indexOf('-');
  if (dashIdx > 0) return raw.slice(0, dashIdx).toLowerCase();
  return 'unknown';
}

/**
 * Inflates a zlib-compressed byte stream using the browser/Node native
 * DecompressionStream API ('deflate' = RFC 1950 zlib format).
 * Gracefully preserves inflated chunks even if trailing Blowfish padding causes
 * a final stream-close error.
 */
export async function inflateZlib(zlibBytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is not supported in this browser.');
  }

  // Locate zlib header (standard 0x78 0x9c / 0x78 0xda / 0x78 0x01 / 0x78 0x5e)
  let start = 0;
  if (zlibBytes.length >= 2 && zlibBytes[0] !== 0x78) {
    for (let i = 0; i < Math.min(32, zlibBytes.length - 1); i++) {
      if (
        zlibBytes[i] === 0x78 &&
        (zlibBytes[i + 1] === 0x9c ||
          zlibBytes[i + 1] === 0xda ||
          zlibBytes[i + 1] === 0x01 ||
          zlibBytes[i + 1] === 0x5e)
      ) {
        start = i;
        break;
      }
    }
  }

  const input = start > 0 ? zlibBytes.subarray(start) : zlibBytes;
  const ds = new DecompressionStream('deflate');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  const chunks = [];
  let totalLen = 0;

  const readPromise = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          totalLen += value.byteLength;
        }
      }
    } catch (err) {
      // Ignore trailing Blowfish padding error once stream data has been inflated
      if (totalLen === 0) throw err;
    }
  })();

  // Stream in 32 KB chunks and feed the final 16 bytes byte-by-byte so Chromium's
  // DecompressionStream flushes 100% of the zlib payload before encountering any
  // trailing Blowfish 8-byte alignment padding bytes.
  const CHUNK_SIZE = 32768;
  const tailStart = Math.max(0, input.byteLength - 16);

  try {
    for (let off = 0; off < tailStart; off += CHUNK_SIZE) {
      const end = Math.min(tailStart, off + CHUNK_SIZE);
      await writer.write(input.subarray(off, end));
    }
    for (let off = tailStart; off < input.byteLength; off++) {
      await writer.write(input.subarray(off, off + 1));
    }
    await writer.close();
  } catch {
    // Trailing Blowfish padding after zlib Z_STREAM_END triggers an expected write/close error
  }

  await readPromise;

  if (totalLen === 0) {
    throw new Error('Zlib decompression produced 0 bytes (corrupt or unsupported replay stream).');
  }

  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Helper: compresses bytes into RFC 1950 zlib stream (used for testing).
 */
export async function deflateZlib(rawBytes) {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();

  const chunks = [];
  let totalLen = 0;
  const readPromise = (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      totalLen += value.byteLength;
    }
  })();

  await writer.write(rawBytes);
  await writer.close();
  await readPromise;

  const out = new Uint8Array(totalLen);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/**
 * Parses a complete .wotreplay file ArrayBuffer into a unified BattleData object.
 *
 * @param {ArrayBuffer | Uint8Array} inputBuffer
 * @param {string} [fileName='battle.wotreplay']
 */
export async function parseWotReplay(inputBuffer, fileName = 'battle.wotreplay') {
  const bytes =
    inputBuffer instanceof Uint8Array ? inputBuffer : new Uint8Array(inputBuffer);
  if (bytes.byteLength < 16) {
    throw new Error('File is too small to be a valid .wotreplay file.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== WOT_REPLAY_MAGIC) {
    throw new Error(
      `Invalid .wotreplay magic header: 0x${magic.toString(16)} (expected 0x11323412).`
    );
  }

  const blockCount = view.getUint32(4, true);
  if (blockCount < 1 || blockCount > 10) {
    throw new Error(`Unexpected .wotreplay JSON block count: ${blockCount}.`);
  }

  let offset = 8;
  const jsonBlocks = [];
  const warnings = [];

  for (let i = 0; i < blockCount; i++) {
    if (offset + 4 > bytes.length) {
      warnings.push(`JSON block ${i} truncated before length prefix.`);
      break;
    }
    const blockLen = view.getUint32(offset, true);
    offset += 4;
    if (blockLen <= 0 || offset + blockLen > bytes.length) {
      warnings.push(`JSON block ${i} invalid length (${blockLen}).`);
      break;
    }
    const text = utf8Decoder.decode(bytes.subarray(offset, offset + blockLen));
    offset += blockLen;
    try {
      jsonBlocks.push(JSON.parse(text));
    } catch (err) {
      warnings.push(`Failed to parse JSON block ${i}: ${err.message}`);
      jsonBlocks.push(null);
    }
  }

  const block0 = jsonBlocks[0] || {};
  const block1 = jsonBlocks[1] || null;
  const battleResults = Array.isArray(block1) ? block1[0] : block1?.common ? block1 : null;
  const vehicleDetails = Array.isArray(block1) ? block1[1] : null;

  // Build initial vehicle registry from block0 + block1
  const vehiclesMap = new Map();
  const rawVehicles = block0.vehicles || vehicleDetails || {};
  let playerEntityId = null;

  for (const [idStr, v] of Object.entries(rawVehicles)) {
    const id = Number(idStr);
    if (!Number.isFinite(id)) continue;
    const vehicleType = v.vehicleType || '';
    const isPlayer =
      (block0.playerName && v.name === block0.playerName) ||
      (block0.playerID && v.accountDBID === block0.playerID);
    if (isPlayer) playerEntityId = id;

    vehiclesMap.set(id, {
      id,
      name: v.name || `Player_${id}`,
      clan: v.clanAbbrev || '',
      team: Number(v.team) || 1,
      vehicleType,
      tankName: formatVehicleName(vehicleType),
      nation: extractNation(vehicleType),
      vehicleClass: v.vehicleClass || inferVehicleClass(vehicleType, v.maxHealth),
      maxHp: Number(v.maxHealth) || 1500,
      isPlayer: Boolean(isPlayer),
      isPlatoon: Number(v.prebattleID || 0) > 0,
      prebattleId: Number(v.prebattleID || 0),
      accountDBID: v.accountDBID || null,
      // Dynamic timeline series
      positions: [], // [{ t, x, z, y, yaw, turretYaw, source }]
      hpEvents: [], // [{ t, hp }]
      deathTime: null,
      killerId: null,
      // Post-battle stats (populated from block1 if present)
      stats: {
        damageDealt: 0,
        damageAssistedRadio: 0,
        damageAssistedTrack: 0,
        damageBlockedByArmor: 0,
        damageReceived: 0,
        kills: 0,
        shots: 0,
        directHits: 0,
        piercings: 0,
        spotted: 0,
        xp: 0,
        mileage: 0,
        lifeTime: 0,
        finalHp: null,
        survived: true,
      },
    });
  }

  // Merge rich post-battle stats from block1 if battle finished
  const personalTelemetry = mergeBlock1Results(
    vehiclesMap,
    battleResults,
    vehicleDetails,
    block0,
    playerEntityId
  );

  // Decrypt & decompress binary packet stream
  const diagnostics = {
    fileName,
    fileSizeBytes: bytes.byteLength,
    jsonBlockCount: jsonBlocks.length,
    hasBattleResults: Boolean(battleResults),
    clientVersion:
      block0.clientVersionFromExe ||
      block0.clientVersionFromXml ||
      'unknown',
    decryptedBytes: 0,
    inflatedBytes: 0,
    totalPackets: 0,
    packetCounts: {},
    positionSamples: 0,
    minimapPositionSamples: 0,
    arenaUpdates: 0,
    healthEvents: 0,
    killEvents: 0,
    chatMessages: 0,
    warnings,
  };

  const events = []; // { t, type: 'kill'|'cap'|'chat'|'shot'|'period', ... }
  const shots = []; // { t, attackerId, targetId, x1, z1, x2, z2, damage }
  const baseCaptures = []; // { t, team, baseId, points, invaders }
  const chatMessages = []; // { t, text }
  const observedCoords = [];
  let battleStartClock = null;
  let battleEndClock = null;
  let maxClock = 0;

  if (offset + 8 < bytes.length) {
    const declaredDecryptedSize = view.getUint32(offset, true);
    const declaredEncryptedSize = view.getUint32(offset + 4, true);
    const encStart = offset + 8;
    const encEnd =
      declaredEncryptedSize > 0 && encStart + declaredEncryptedSize <= bytes.length
        ? encStart + declaredEncryptedSize
        : bytes.length;

    const encryptedSlice = bytes.subarray(encStart, encEnd);
    const decrypted = decryptWotReplayStream(encryptedSlice, { skipHeader: false });
    diagnostics.decryptedBytes = decrypted.byteLength;

    let packetStream = null;
    try {
      packetStream = await inflateZlib(decrypted);
      diagnostics.inflatedBytes = packetStream.byteLength;
    } catch (err) {
      warnings.push(
        `Binary packet stream decompression failed (${err.message}). Showing metadata/scoreboard only.`
      );
    }

    if (packetStream && packetStream.byteLength >= 12) {
      const parsedStream = parsePacketStream(packetStream, vehiclesMap, {
        diagnostics,
        events,
        shots,
        baseCaptures,
        chatMessages,
        observedCoords,
      });
      battleStartClock = parsedStream.battleStartClock;
      battleEndClock = parsedStream.battleEndClock;
      maxClock = parsedStream.maxClock;
      if (declaredDecryptedSize > 0 && Math.abs(declaredDecryptedSize - packetStream.byteLength) > 64) {
        // Non-fatal informational note
        diagnostics.declaredDecryptedSize = declaredDecryptedSize;
      }
    }
  } else {
    warnings.push('No encrypted binary packet stream found after JSON blocks.');
  }

  // Reconcile missing kill events from block1 if binary stream omitted them
  reconcileDeathsAndHp(vehiclesMap, events, battleResults, maxClock);

  // Normalize timestamps (shift so battleStartClock is t=0 if countdown existed, or keep >= 0)
  const timeOrigin =
    battleStartClock !== null && battleStartClock > 0 && battleStartClock < 60
      ? battleStartClock
      : 0;

  const duration = Math.max(
    1,
    Math.ceil(
      battleResults?.common?.duration ||
        (battleEndClock !== null ? battleEndClock - timeOrigin : maxClock - timeOrigin) ||
        maxClock ||
        60
    )
  );

  normalizeTimelines(vehiclesMap, events, shots, baseCaptures, chatMessages, timeOrigin, duration);

  // Resolve map metadata & bounds (dynamically expanding if needed)
  const mapInfo = resolveMapInfo(
    block0.mapName,
    block0.mapDisplayName,
    observedCoords
  );

  const vehicles = Array.from(vehiclesMap.values());
  refineGuessedClasses(vehicles);

  // Auto-orient bases[1] / bases[2] if Team 1 actually spawned closer to bases[2]
  if (mapInfo.bases?.[1] && mapInfo.bases?.[2]) {
    const t1Spawns = vehicles
      .filter((v) => v.team === 1 && v.positions.length > 0 && v.positions[0].t <= 45)
      .map((v) => v.positions[0]);
    if (t1Spawns.length >= 3) {
      const avgX = t1Spawns.reduce((s, p) => s + p.x, 0) / t1Spawns.length;
      const avgZ = t1Spawns.reduce((s, p) => s + p.z, 0) / t1Spawns.length;
      const d1 = Math.hypot(avgX - mapInfo.bases[1].x, avgZ - mapInfo.bases[1].z);
      const d2 = Math.hypot(avgX - mapInfo.bases[2].x, avgZ - mapInfo.bases[2].z);
      if (d2 + 80 < d1) {
        const tmp = mapInfo.bases[1];
        mapInfo.bases[1] = mapInfo.bases[2];
        mapInfo.bases[2] = tmp;
      }
    }
  }
  const playerTeam =
    vehicles.find((v) => v.isPlayer)?.team ||
    vehicles.find((v) => v.id === playerEntityId)?.team ||
    1;

  // Mark platoon mates
  const playerPrebattleId = vehicles.find((v) => v.isPlayer)?.prebattleId || 0;
  if (playerPrebattleId > 0) {
    for (const v of vehicles) {
      v.isPlatoon = v.prebattleId === playerPrebattleId && !v.isPlayer;
    }
  }

  const teamHpTimeline = buildTeamHpTimeline(vehicles, duration, playerTeam);

  const winnerTeam = battleResults?.common?.winnerTeam ?? null;
  let result = 'unknown';
  if (winnerTeam === 0) result = 'draw';
  else if (winnerTeam === playerTeam) result = 'victory';
  else if (winnerTeam !== null) result = 'defeat';

  return {
    source: 'wotreplay',
    fileName,
    meta: {
      mapName: block0.mapName || mapInfo.id,
      mapDisplayName: block0.mapDisplayName || mapInfo.nameEn,
      gameplayId: block0.gameplayID || 'ctf',
      battleType: block0.battleType ?? 1,
      dateTime: block0.dateTime || '',
      regionCode: block0.regionCode || '',
      clientVersion: diagnostics.clientVersion,
      playerName: block0.playerName || '',
      playerVehicle: formatVehicleName(block0.playerVehicle || ''),
      playerEntityId,
      playerTeam,
      winnerTeam,
      result,
      finishReason: battleResults?.common?.finishReason ?? null,
      duration,
    },
    map: mapInfo,
    vehicles,
    vehiclesById: vehiclesMap,
    events,
    shots,
    baseCaptures,
    chatMessages,
    teamHpTimeline,
    personalTelemetry,
    diagnostics,
  };
}

function mergeBlock1Results(
  vehiclesMap,
  battleResults,
  vehicleDetails,
  block0,
  playerEntityId
) {
  if (!battleResults) return null;

  // Map accountDBID -> vehicle entity if needed
  const byAccountId = new Map();
  for (const v of vehiclesMap.values()) {
    if (v.accountDBID) byAccountId.set(String(v.accountDBID), v);
  }

  // Merge vehicleDetails if block0 was sparse
  if (vehicleDetails && typeof vehicleDetails === 'object') {
    for (const [idStr, vd] of Object.entries(vehicleDetails)) {
      const id = Number(idStr);
      if (!Number.isFinite(id)) continue;
      if (!vehiclesMap.has(id)) {
        const vehicleType = vd.vehicleType || '';
        vehiclesMap.set(id, {
          id,
          name: vd.name || `Player_${id}`,
          clan: vd.clanAbbrev || '',
          team: Number(vd.team) || 1,
          vehicleType,
          tankName: formatVehicleName(vehicleType),
          nation: extractNation(vehicleType),
          vehicleClass: vd.vehicleClass || inferVehicleClass(vehicleType, vd.maxHealth),
          maxHp: Number(vd.maxHealth) || 1500,
          isPlayer: Boolean(block0.playerName && vd.name === block0.playerName),
          isPlatoon: false,
          prebattleId: Number(vd.prebattleID || 0),
          accountDBID: vd.accountDBID || null,
          positions: [],
          hpEvents: [],
          deathTime: null,
          killerId: null,
          stats: {
            damageDealt: 0,
            damageAssistedRadio: 0,
            damageAssistedTrack: 0,
            damageBlockedByArmor: 0,
            damageReceived: 0,
            kills: 0,
            shots: 0,
            directHits: 0,
            piercings: 0,
            spotted: 0,
            xp: 0,
            mileage: 0,
            lifeTime: 0,
            finalHp: null,
            survived: true,
          },
        });
      }
    }
  }

  const resVehicles = battleResults.vehicles || {};
  for (const [idStr, rawEntry] of Object.entries(resVehicles)) {
    const entry = Array.isArray(rawEntry) ? rawEntry[0] : rawEntry;
    if (!entry || typeof entry !== 'object') continue;
    const id = Number(idStr);
    const v =
      vehiclesMap.get(id) ||
      (entry.accountDBID ? byAccountId.get(String(entry.accountDBID)) : null);
    if (!v) continue;

    if (entry.maxHealth > 0) v.maxHp = Number(entry.maxHealth);
    if (entry.team) v.team = Number(entry.team);

    v.stats.damageDealt = Number(entry.damageDealt || 0);
    v.stats.damageAssistedRadio = Number(entry.damageAssistedRadio || 0);
    v.stats.damageAssistedTrack = Number(entry.damageAssistedTrack || 0);
    v.stats.damageBlockedByArmor = Number(entry.damageBlockedByArmor || 0);
    v.stats.damageReceived = Number(entry.damageReceived || 0);
    v.stats.kills = Number(entry.kills || 0);
    v.stats.shots = Number(entry.shots || 0);
    v.stats.directHits = Number(entry.directHits || entry.hits || 0);
    v.stats.piercings = Number(entry.piercings || 0);
    v.stats.spotted = Number(entry.spotted || 0);
    v.stats.xp = Number(entry.xp || 0);
    v.stats.mileage = Number(entry.mileage || 0);
    v.stats.lifeTime = Number(entry.lifeTime || 0);
    v.stats.finalHp =
      typeof entry.health === 'number' ? Math.max(0, entry.health) : null;
    v.stats.survived =
      entry.deathReason === -1 ||
      entry.deathReason === undefined ||
      (typeof entry.health === 'number' && entry.health > 0);

    if (!v.stats.survived && entry.killerID) {
      v.killerId = Number(entry.killerID);
    }

    // Only artillery can deal stun-assisted damage: this battle-result signal is
    // authoritative and overrides any name-pattern guess (e.g. Conqueror_Gun,
    // G_Tiger codes that the heavy-tank regex would otherwise claim).
    if (Number(entry.damageAssistedStun || 0) > 0) v.vehicleClass = 'SPG';
  }

  // Same check for the recording player from the personal results block.
  const personalObj = battleResults?.personal;
  if (personalObj && typeof personalObj === 'object') {
    const ownVeh =
      vehiclesMap.get(playerEntityId) ||
      Array.from(vehiclesMap.values()).find((x) => x.isPlayer);
    const personalStun = Object.values(personalObj).some(
      (p) => p && typeof p === 'object' && Number(p.damageAssistedStun || 0) > 0
    );
    if (ownVeh && personalStun) ownVeh.vehicleClass = 'SPG';
  }

  return extractPersonalTelemetry(battleResults, vehiclesMap, playerEntityId);
}

function extractPersonalTelemetry(battleResults, vehiclesMap, playerEntityId) {
  const personalObj = battleResults?.personal;
  if (!personalObj || typeof personalObj !== 'object') return null;

  const entryPair = Object.entries(personalObj).find(
    ([k, val]) => k !== 'avatar' && val && typeof val === 'object' && 'damageDealt' in val
  );
  const p = entryPair ? entryPair[1] : personalObj.avatar || null;
  if (!p || typeof p !== 'object') return null;

  const enemyInteractions = [];
  let artyDamageReceived = 0;
  let artyHitsReceived = 0;
  let artyStunCount = Number(p.stunNum || 0);
  let artyStunDuration = Number(p.stunDuration || 0);
  let tdDamageReceived = 0;

  if (p.details && typeof p.details === 'object') {
    for (const [rawKey, d] of Object.entries(p.details)) {
      if (!d || typeof d !== 'object') continue;
      const m = String(rawKey).match(/(\d+)/);
      const enemyId = m ? Number(m[1]) : 0;
      const enemyVeh = vehiclesMap.get(enemyId) || null;
      const dmgRecv = Number(d.damageReceived || 0);
      const dmgDealt = Number(d.damageDealt || 0);
      const dmgBlocked = Number(d.damageBlockedByArmor || 0);
      const directHitsRecv = Number(d.directHitsReceived || 0);
      const explHits = Number(d.explosionHits || 0);
      const stunNum = Number(d.stunNum || 0);
      const stunDur = Number(d.stunDuration || 0);

      if (enemyVeh?.vehicleClass === 'SPG') {
        artyDamageReceived += dmgRecv;
        artyHitsReceived += directHitsRecv + (dmgRecv > 0 && directHitsRecv === 0 ? 1 : 0);
        if (stunNum > artyStunCount) artyStunCount = stunNum;
        if (stunDur > artyStunDuration) artyStunDuration = stunDur;
      } else if (enemyVeh?.vehicleClass === 'AT-SPG') {
        tdDamageReceived += dmgRecv;
      }

      if (dmgRecv > 0 || dmgDealt > 0 || dmgBlocked > 0 || directHitsRecv > 0) {
        enemyInteractions.push({
          enemyId,
          tankName: enemyVeh?.tankName || `#${enemyId}`,
          playerName: enemyVeh?.name || '',
          vehicleClass: enemyVeh?.vehicleClass || 'mediumTank',
          damageDealt: dmgDealt,
          damageReceived: dmgRecv,
          damageBlocked: dmgBlocked,
          directHitsReceived: directHitsRecv,
          noDamageHitsReceived: Number(d.noDamageDirectHitsReceived || 0),
          ricochetsReceived: Number(d.rickochetsReceived || 0),
          directHitsDealt: Number(d.directHits || 0),
          piercingsDealt: Number(d.piercings || 0),
          explosionHits: explHits,
          critsDealt: Number(d.crits || 0),
          killedTarget: Number(d.targetKills || 0) > 0,
        });
      }
    }
  }

  enemyInteractions.sort((a, b) => b.damageReceived - a.damageReceived);

  return {
    playerEntityId,
    movingAvgDamage: Number(p.movingAvgDamage || 0),
    damageRating: Number(p.damageRating || 0),
    percentFromTotalTeamDamage: Number(p.percentFromTotalTeamDamage || 0),
    percentFromSecondBestDamage: Number(p.percentFromSecondBestDamage || 0),
    damageReceivedFromInvisibles: Number(p.damageReceivedFromInvisibles || 0),
    explosionHitsReceived: Number(p.explosionHitsReceived || 0),
    directHitsReceived: Number(p.directHitsReceived || 0),
    piercingsReceived: Number(p.piercingsReceived || 0),
    noDamageDirectHitsReceived: Number(p.noDamageDirectHitsReceived || 0),
    potentialDamageReceived: Number(p.potentialDamageReceived || 0),
    sniperDamageDealt: Number(p.sniperDamageDealt || 0),
    damagedCount: Number(p.damaged || 0),
    artyDamageReceived,
    artyHitsReceived,
    artyStunCount,
    artyStunDuration: Math.round(artyStunDuration * 10) / 10,
    tdDamageReceived,
    enemyInteractions,
  };
}

function parsePacketStream(stream, vehiclesMap, ctx) {
  const { diagnostics, events, shots, baseCaptures, chatMessages, observedCoords } = ctx;
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  let pos = 0;
  const len = stream.byteLength;
  let battleStartClock = null;
  let battleEndClock = null;
  let maxClock = 0;

  // Keep last recorded position per entity for gentle downsampling
  const lastPosSample = new Map();
  // Active shell tracers keyed by shotId so stopTracer completes exact impact coords
  const activeTracers = new Map();

  while (pos + 12 <= len) {
    const payloadSize = view.getUint32(pos, true);
    const packetType = view.getUint32(pos + 4, true);
    const clock = view.getFloat32(pos + 8, true);
    const payloadStart = pos + 12;
    const payloadEnd = payloadStart + payloadSize;

    if (payloadSize > 10_000_000 || payloadEnd > len) {
      diagnostics.warnings.push(
        `Stopped packet iteration at byte ${pos}: payloadSize=${payloadSize} exceeds stream (${len}).`
      );
      break;
    }

    diagnostics.totalPackets++;
    const typeKey = `0x${packetType.toString(16).padStart(2, '0')}`;
    diagnostics.packetCounts[typeKey] = (diagnostics.packetCounts[typeKey] || 0) + 1;

    const validClock = Number.isFinite(clock) && clock >= 0 && clock < 7200 ? clock : maxClock;
    if (validClock > maxClock) maxClock = validClock;

    const payload = stream.subarray(payloadStart, payloadEnd);

    if (packetType === 0x0a) {
      handlePositionPacket(payload, validClock, vehiclesMap, lastPosSample, observedCoords, diagnostics);
    } else if (packetType === 0x1c) {
      handleTurretPacket(payload, validClock, vehiclesMap);
    } else if (packetType === 0x23) {
      handleChatPacket(payload, validClock, chatMessages, events, diagnostics);
    } else if (
      packetType === 0x08 ||
      packetType === 0x07 ||
      packetType === 0x20 ||
      packetType === 0x21 ||
      packetType === 0x22
    ) {
      const periodUpdate = handleEntityOrArenaPacket(
        packetType,
        payload,
        validClock,
        vehiclesMap,
        { diagnostics, events, shots, baseCaptures, chatMessages, observedCoords, lastPosSample, activeTracers }
      );
      if (periodUpdate) {
        if (periodUpdate.period === 2 && battleStartClock === null) {
          battleStartClock = validClock;
        } else if (periodUpdate.period === 3) {
          battleEndClock = validClock;
        }
      }
    }

    pos = payloadEnd;
  }

  return { battleStartClock, battleEndClock, maxClock };
}

function handlePositionPacket(payload, clock, vehiclesMap, lastPosSample, observedCoords, diagnostics) {
  if (payload.byteLength < 32) return;
  const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const entityId = pv.getUint32(0, true);
  const vehicle = vehiclesMap.get(entityId);
  if (!vehicle) return;

  let x = NaN;
  let y = NaN;
  let z = NaN;
  let yaw = 0;

  // Layout A: WoT 2.x (45 bytes: entityId(0), spaceId(4), x(8), y(12), z(16), vx(20), vy(24), vz(28), yaw(32), pitch(36), roll(40), flag(44))
  if (payload.byteLength === 45) {
    const cx = pv.getFloat32(8, true);
    const cy = pv.getFloat32(12, true);
    const cz = pv.getFloat32(16, true);
    const cyaw = pv.getFloat32(32, true);
    if (isValidMapCoord(cx, cz) && Math.abs(cy) < 1000) {
      x = cx;
      y = cy;
      z = cz;
      yaw = Number.isFinite(cyaw) && Math.abs(cyaw) <= 7 ? cyaw : 0;
    }
  }

  // Layout B: WoT 1.x (48+ bytes: entityId(0), spaceId(4), vehicleId(8), x(12), y(16), z(20), vx..vz(24..35), yaw(36))
  if (!Number.isFinite(x) && payload.byteLength >= 48) {
    const cx = pv.getFloat32(12, true);
    const cy = pv.getFloat32(16, true);
    const cz = pv.getFloat32(20, true);
    const cyaw = pv.getFloat32(36, true);
    if (isValidMapCoord(cx, cz) && Math.abs(cy) < 1000) {
      x = cx;
      y = cy;
      z = cz;
      yaw = Number.isFinite(cyaw) && Math.abs(cyaw) <= 7 ? cyaw : 0;
    }
  }

  // Layout C: Compact fallback (32+ bytes: entityId(0), spaceId(4), x(8), y(12), z(16), yaw(20))
  if (!Number.isFinite(x)) {
    const cx = pv.getFloat32(8, true);
    const cy = pv.getFloat32(12, true);
    const cz = pv.getFloat32(16, true);
    const cyaw = pv.getFloat32(20, true);
    if (isValidMapCoord(cx, cz) && Math.abs(cy) < 1000) {
      x = cx;
      y = cy;
      z = cz;
      yaw = Number.isFinite(cyaw) && Math.abs(cyaw) <= 7 ? cyaw : 0;
    }
  }

  if (!Number.isFinite(x)) return;

  const prev = lastPosSample.get(entityId);
  if (prev && clock - prev.t < 0.2) {
    const distSq = (x - prev.x) ** 2 + (z - prev.z) ** 2;
    if (distSq < 0.25 && Math.abs(yaw - prev.yaw) < 0.05) {
      return; // Skip ultra-dense redundant stationary samples
    }
  }

  const sample = { t: clock, x, y, z, yaw, turretYaw: null, source: 'aoi' };
  vehicle.positions.push(sample);
  lastPosSample.set(entityId, sample);
  diagnostics.positionSamples++;
  if (observedCoords.length < 5000) {
    observedCoords.push({ x, z });
  }
}

function handleTurretPacket(payload, clock, vehiclesMap) {
  if (payload.byteLength < 8) return;
  const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const entityId = pv.getUint32(0, true);
  const vehicle = vehiclesMap.get(entityId);
  if (!vehicle || vehicle.positions.length === 0) return;
  const turretYaw = pv.getFloat32(4, true);
  if (Number.isFinite(turretYaw) && Math.abs(turretYaw) <= 7) {
    const last = vehicle.positions[vehicle.positions.length - 1];
    if (Math.abs(clock - last.t) < 2) {
      last.turretYaw = turretYaw;
    }
  }
}

function handleChatPacket(payload, clock, chatMessages, events, diagnostics) {
  if (payload.byteLength < 6) return;
  const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  let text = '';

  // BigWorld chat packet often has a u32 length prefix followed by UTF-8/HTML message
  const strLen = pv.getUint32(0, true);
  if (strLen > 0 && strLen <= payload.byteLength - 4 && strLen < 2048) {
    text = utf8Decoder.decode(payload.subarray(4, 4 + strLen));
  } else {
    const raw = utf8Decoder.decode(payload);
    // Extract readable portion
    text = raw.replace(/[\x00-\x1f]+/g, ' ').trim();
  }

  // Strip BigWorld <font ...> HTML tags & HTML entities safely
  const clean = text
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length >= 2 && /[a-zA-Z0-9\u00C0-\u024F\u0400-\u04FF]/.test(clean)) {
    chatMessages.push({ t: clock, text: clean });
    events.push({ t: clock, type: 'chat', text: clean });
    diagnostics.chatMessages++;
  }
}

function handleEntityOrArenaPacket(packetType, payload, clock, vehiclesMap, ctx) {
  const { diagnostics, events, baseCaptures, observedCoords, lastPosSample, activeTracers } = ctx;
  if (payload.byteLength < 8) return null;
  const pv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

  // 1. Check for embedded Python Pickle (ArenaUpdate in 0x08 / 0x20 / 0x21 / 0x22)
  const pickled = findAndUnpickle(payload, Math.min(payload.byteLength - 2, 48));
  if (pickled) {
    diagnostics.arenaUpdates++;
    let updateType = null;
    if (packetType === 0x08 && payload.byteLength >= 13) {
      const candidate = pv.getUint8(12);
      if (candidate >= 1 && candidate <= 40) updateType = candidate;
    }
    if (updateType === null && pickled.offset >= 8) {
      const candidate1 = pv.getUint8(pickled.offset - 5);
      const candidate2 = pv.getUint8(4);
      if (candidate1 >= 1 && candidate1 <= 40) updateType = candidate1;
      else if (candidate2 >= 1 && candidate2 <= 40) updateType = candidate2;
    } else if (updateType === null && pickled.offset >= 1) {
      updateType = pv.getUint8(pickled.offset - 1);
    }

    return processArenaUpdate(updateType, pickled.value, clock, vehiclesMap, {
      diagnostics,
      events,
      baseCaptures,
      observedCoords,
      lastPosSample,
    });
  }

  const entityId = pv.getUint32(0, true);
  const vehicle = vehiclesMap.get(entityId);

  // 2. Avatar shell tracers (showTracer / stopTracer) in 0x08
  if (!vehicle && packetType === 0x08 && payload.byteLength >= 28 && activeTracers) {
    const argSize = pv.getUint32(8, true);
    // showTracer: argSize ~46-54 bytes, args[0..4] is shooterId (known vehicle), args[4..8] is shotId, args[16..28] is startPos (x,y,z)
    if (argSize >= 44 && argSize <= 60 && 12 + 44 <= payload.byteLength) {
      const shooterId = pv.getUint32(12, true);
      if (vehiclesMap.has(shooterId)) {
        const shotId = pv.getUint32(16, true);
        const sx = pv.getFloat32(28, true);
        const sy = pv.getFloat32(32, true);
        const sz = pv.getFloat32(36, true);
        if (isValidMapCoord(sx, sz) && Math.abs(sy) < 1000) {
          activeTracers.set(shotId, { t: clock, shooterId, x1: sx, z1: sz });
          return null;
        }
      }
    }
    // stopTracer: argSize === 16, args[0..4] is shotId, args[4..16] is endPos (x,y,z)
    if (argSize === 16 && 12 + 16 <= payload.byteLength) {
      const shotId = pv.getUint32(12, true);
      const tracer = activeTracers.get(shotId);
      if (tracer) {
        activeTracers.delete(shotId);
        const ex = pv.getFloat32(16, true);
        const ez = pv.getFloat32(24, true);
        if (isValidMapCoord(ex, ez)) {
          ctx.shots.push({
            t: tracer.t,
            attackerId: tracer.shooterId,
            targetId: null,
            x1: tracer.x1,
            z1: tracer.z1,
            x2: ex,
            z2: ez,
            damage: 0,
            isTracer: true,
          });
        }
      }
      return null;
    }
  }

  if (!vehicle) return null;

  // 3. Check for vehicle health change in 0x08 (EntityMethod)
  if (packetType === 0x08 && payload.byteLength >= 14) {
    // Standard onHealthChanged(newHealth: i16, oldHealth: i16, attackerId: u32, attackReasonId: u8)
    // or compact onHealthChanged(newHealth: i16, attackerId: u32, attackReasonId: u8)
    const argSize = pv.getUint32(8, true);
    if (argSize >= 7 && argSize <= 16 && 12 + argSize <= payload.byteLength) {
      const newHp = pv.getInt16(12, true);
      if (newHp >= 0 && newHp <= vehicle.maxHp) {
        const maybeAttacker1 = argSize >= 7 ? pv.getUint32(14, true) : 0;
        const maybeAttacker2 = argSize >= 9 ? pv.getUint32(16, true) : 0;
        const knownAttacker = vehiclesMap.has(maybeAttacker2)
          ? maybeAttacker2
          : vehiclesMap.has(maybeAttacker1)
            ? maybeAttacker1
            : null;

        if (knownAttacker !== null) {
          const prevHp =
            vehicle.hpEvents.length > 0
              ? vehicle.hpEvents[vehicle.hpEvents.length - 1].hp
              : vehicle.maxHp;
          if (newHp <= prevHp && newHp !== prevHp) {
            vehicle.hpEvents.push({ t: clock, hp: newHp });
            diagnostics.healthEvents++;
            const dmg = prevHp - newHp;
            if (dmg > 0) {
              const attacker = vehiclesMap.get(knownAttacker);
              const aPos = attacker?.positions[attacker.positions.length - 1];
              const vPos = vehicle.positions[vehicle.positions.length - 1];
              if (aPos && vPos) {
                ctx.shots.push({
                  t: clock,
                  attackerId: knownAttacker,
                  targetId: entityId,
                  x1: aPos.x,
                  z1: aPos.z,
                  x2: vPos.x,
                  z2: vPos.z,
                  damage: dmg,
                  isTracer: false,
                });
              }
            }
          }
        }
      }
    }
  }

  return null;
}

function processArenaUpdate(updateType, value, clock, vehiclesMap, ctx) {
  const { diagnostics, events, baseCaptures, observedCoords, lastPosSample } = ctx;
  if (value === null || value === undefined) return null;

  // Case 1: UPDATE_POSITIONS -> dict { vehicleId: [x, z] } (teammates outside AOI)
  if (
    !Array.isArray(value) &&
    typeof value === 'object' &&
    Object.keys(value).length > 0
  ) {
    let matchedCoords = 0;
    for (const [k, coords] of Object.entries(value)) {
      const vid = Number(k);
      const vehicle = vehiclesMap.get(vid);
      if (
        vehicle &&
        Array.isArray(coords) &&
        coords.length >= 2 &&
        typeof coords[0] === 'number' &&
        typeof coords[1] === 'number' &&
        isValidMapCoord(coords[0], coords[1])
      ) {
        matchedCoords++;
        const x = coords[0];
        const z = coords[1];
        const prev = lastPosSample.get(vid);
        // Only add minimap position if we haven't had a fresh high-precision AOI update in last 0.8s
        if (!prev || prev.source !== 'aoi' || clock - prev.t > 0.8) {
          const yaw = prev ? Math.atan2(x - prev.x, z - prev.z) : 0;
          const sample = { t: clock, x, y: 0, z, yaw, turretYaw: null, source: 'minimap' };
          vehicle.positions.push(sample);
          lastPosSample.set(vid, sample);
          diagnostics.minimapPositionSamples++;
          if (observedCoords.length < 5000) observedCoords.push({ x, z });
        }
      }
    }
    if (matchedCoords > 0) return null;
  }

  // Case 2: UPDATE_VEHICLE_KILLED -> [victimId, killerId, equipmentId, reason]
  if (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= 6 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    vehiclesMap.has(value[0]) &&
    (updateType === 6 ||
      (value.length >= 3 &&
        typeof value[2] === 'number' &&
        (vehiclesMap.has(value[1]) || value[1] === 0)))
  ) {
    const victimId = value[0];
    const killerId = value[1];
    const reason = value[3] ?? 0;
    const victim = vehiclesMap.get(victimId);
    if (victim && victim.deathTime === null) {
      victim.deathTime = clock;
      victim.killerId = killerId || victim.killerId;
      victim.hpEvents.push({ t: clock, hp: 0 });
      diagnostics.killEvents++;
      events.push({
        t: clock,
        type: 'kill',
        victimId,
        killerId,
        reason,
      });
    }
    return null;
  }

  // Case 3: UPDATE_BASE_POINTS -> [team, baseId, points, timeLeft, invadersCount, capturingStopped]
  // Note: updateType is 7 in WoT 1.x and 8 in WoT 2.x; 6-element tuple uniquely identifies it.
  if (
    (updateType === 7 || updateType === 8) &&
    Array.isArray(value) &&
    value.length === 6 &&
    (value[0] === 1 || value[0] === 2) &&
    typeof value[2] === 'number' &&
    value[2] >= 0 &&
    value[2] <= 100
  ) {
    baseCaptures.push({
      t: clock,
      team: value[0],
      baseId: value[1],
      points: value[2],
      invaders: Number(value[4] || 0),
    });
    return null;
  }

  // Case 4: UPDATE_BASE_CAPTURED -> [team, baseId]
  if (
    (updateType === 8 || updateType === 9) &&
    Array.isArray(value) &&
    value.length === 2 &&
    (value[0] === 1 || value[0] === 2)
  ) {
    events.push({ t: clock, type: 'cap', team: value[0], baseId: value[1] });
    baseCaptures.push({ t: clock, team: value[0], baseId: value[1], points: 100, invaders: 1 });
    return null;
  }

  // Case 5: UPDATE_PERIOD -> [period, periodEndTime, periodLength, activities]
  if (
    updateType === 3 &&
    Array.isArray(value) &&
    value.length >= 3 &&
    typeof value[0] === 'number' &&
    value[0] >= 0 &&
    value[0] <= 4
  ) {
    events.push({ t: clock, type: 'period', period: value[0] });
    return { period: value[0] };
  }

  return null;
}

function reconcileDeathsAndHp(vehiclesMap, events, battleResults, maxClock) {
  const existingKillVictims = new Set(
    events.filter((e) => e.type === 'kill').map((e) => e.victimId)
  );

  for (const v of vehiclesMap.values()) {
    // Ensure initial full HP at t=0
    v.hpEvents.sort((a, b) => a.t - b.t);
    if (v.hpEvents.length === 0 || v.hpEvents[0].t > 0) {
      v.hpEvents.unshift({ t: 0, hp: v.maxHp });
    }

    // If battleResults says vehicle died, ensure deathTime & kill event exist
    if (battleResults && !v.stats.survived && v.deathTime === null) {
      const approxDeath =
        v.stats.lifeTime > 0
          ? v.stats.lifeTime
          : v.positions.length > 0
            ? v.positions[v.positions.length - 1].t
            : maxClock;
      v.deathTime = approxDeath;
      v.hpEvents.push({ t: approxDeath, hp: 0 });
      if (!existingKillVictims.has(v.id)) {
        events.push({
          t: approxDeath,
          type: 'kill',
          victimId: v.id,
          killerId: v.killerId || 0,
          reason: 0,
        });
      }
    } else if (
      battleResults &&
      v.stats.survived &&
      v.stats.finalHp !== null &&
      v.hpEvents[v.hpEvents.length - 1].hp > v.stats.finalHp
    ) {
      // Ensure end-of-match HP matches finalHp even if intermediate HP packets weren't decoded
      const tEnd = battleResults.common?.duration || maxClock || 60;
      v.hpEvents.push({ t: tEnd, hp: v.stats.finalHp });
    }
  }
}

function normalizeTimelines(vehiclesMap, events, shots, baseCaptures, chatMessages, timeOrigin, duration) {
  const shift = (t) => Math.max(0, Math.min(duration, t - timeOrigin));

  for (const v of vehiclesMap.values()) {
    v.positions.sort((a, b) => a.t - b.t);
    for (const p of v.positions) {
      p.t = shift(p.t);
    }
    v.hpEvents.sort((a, b) => a.t - b.t);
    for (const h of v.hpEvents) {
      h.t = shift(h.t);
    }
    if (v.deathTime !== null) {
      v.deathTime = shift(v.deathTime);
    }
    // Precompute cumulative distance traveled per position sample
    let cumDist = 0;
    for (let i = 0; i < v.positions.length; i++) {
      if (i > 0) {
        const dx = v.positions[i].x - v.positions[i - 1].x;
        const dz = v.positions[i].z - v.positions[i - 1].z;
        const step = Math.hypot(dx, dz);
        if (step < 120) cumDist += step; // Ignore impossible teleport glitches
      }
      v.positions[i].dist = cumDist;
    }
  }

  for (const e of events) e.t = shift(e.t);
  events.sort((a, b) => a.t - b.t);

  for (const s of shots) s.t = shift(s.t);
  shots.sort((a, b) => a.t - b.t);

  for (const b of baseCaptures) b.t = shift(b.t);
  baseCaptures.sort((a, b) => a.t - b.t);

  for (const c of chatMessages) c.t = shift(c.t);
  chatMessages.sort((a, b) => a.t - b.t);
}

/**
 * Builds 1-second resolution Team HP & Alive Count curves for interactive charts.
 */
export function buildTeamHpTimeline(vehicles, duration, playerTeam = 1) {
  const step = duration > 900 ? 2 : 1;
  const allyTeam = playerTeam;
  const enemyTeam = playerTeam === 1 ? 2 : 1;
  const points = [];

  let allyMaxHp = 0;
  let enemyMaxHp = 0;
  for (const v of vehicles) {
    if (v.team === allyTeam) allyMaxHp += v.maxHp;
    else enemyMaxHp += v.maxHp;
  }

  for (let t = 0; t <= duration; t += step) {
    let allyHp = 0;
    let enemyHp = 0;
    let allyAlive = 0;
    let enemyAlive = 0;

    for (const v of vehicles) {
      const hp = getVehicleHpAt(v, t);
      const alive = hp > 0 && (v.deathTime === null || t < v.deathTime);
      if (v.team === allyTeam) {
        allyHp += alive ? hp : 0;
        if (alive) allyAlive++;
      } else if (v.team === enemyTeam) {
        enemyHp += alive ? hp : 0;
        if (alive) enemyAlive++;
      }
    }

    points.push({
      t,
      allyHp,
      enemyHp,
      allyMaxHp,
      enemyMaxHp,
      allyAlive,
      enemyAlive,
      hpDiff: allyHp - enemyHp,
    });
  }

  return points;
}

/**
 * Binary search helper: returns index of last element with item.t <= t (or -1).
 */
export function findLastIndexAtOrBefore(arr, t) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid].t <= t) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

export function getVehicleHpAt(vehicle, t) {
  if (vehicle.deathTime !== null && t >= vehicle.deathTime) return 0;
  const evs = vehicle.hpEvents;
  if (!evs || evs.length === 0) return vehicle.maxHp;
  const idx = findLastIndexAtOrBefore(evs, t);
  if (idx < 0) return evs[0].hp;
  return evs[idx].hp;
}

function lerpAngle(a, b, alpha) {
  let diff = ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  return a + diff * alpha;
}

/**
 * Computes interpolated battle snapshot at exact time `t` (seconds).
 * Fast O(V * log P) lookup designed for 60 FPS animation & instant scrubbing.
 */
export function getBattleStateAt(battle, t) {
  const clampedT = Math.max(0, Math.min(battle.meta.duration, t));
  const playerTeam = battle.meta.playerTeam || 1;
  const enemyTeam = playerTeam === 1 ? 2 : 1;

  // Count kills up to clampedT
  const killsByVehicle = new Map();
  for (const ev of battle.events) {
    if (ev.t > clampedT) break;
    if (ev.type === 'kill' && ev.killerId) {
      killsByVehicle.set(ev.killerId, (killsByVehicle.get(ev.killerId) || 0) + 1);
    }
  }

  let allyHp = 0;
  let enemyHp = 0;
  let allyMaxHp = 0;
  let enemyMaxHp = 0;
  let allyAlive = 0;
  let enemyAlive = 0;

  const tankStates = [];

  for (const v of battle.vehicles) {
    const hp = getVehicleHpAt(v, clampedT);
    const alive = hp > 0 && (v.deathTime === null || clampedT < v.deathTime);
    const isAlly = v.team === playerTeam;

    if (isAlly) {
      allyMaxHp += v.maxHp;
      if (alive) {
        allyHp += hp;
        allyAlive++;
      }
    } else if (v.team === enemyTeam) {
      enemyMaxHp += v.maxHp;
      if (alive) {
        enemyHp += hp;
        enemyAlive++;
      }
    }

    const posList = v.positions;
    let x = null;
    let z = null;
    let yaw = 0;
    let turretYaw = null;
    let speedKmh = 0;
    let distanceMeters = 0;
    let spotted = false;
    let hasPosition = false;

    if (posList && posList.length > 0) {
      const idx = findLastIndexAtOrBefore(posList, clampedT);
      if (idx >= 0) {
        const p0 = posList[idx];
        const p1 = idx + 1 < posList.length ? posList[idx + 1] : null;
        hasPosition = true;

        const dtSinceP0 = clampedT - p0.t;
        // Enemies are considered currently spotted if we have a fresh position update within 4.5s
        // Allies are always visible on minimap
        spotted = isAlly ? alive : alive && dtSinceP0 <= 4.5;

        if (p1 && p1.t > p0.t && p1.t - p0.t <= 8 && alive) {
          const alpha = (clampedT - p0.t) / (p1.t - p0.t);
          const segDist = Math.hypot(p1.x - p0.x, p1.z - p0.z);
          if (segDist < 150) {
            x = p0.x + (p1.x - p0.x) * alpha;
            z = p0.z + (p1.z - p0.z) * alpha;
            yaw = lerpAngle(p0.yaw || 0, p1.yaw || 0, alpha);
            turretYaw =
              p0.turretYaw !== null && p1.turretYaw !== null
                ? lerpAngle(p0.turretYaw, p1.turretYaw, alpha)
                : p0.turretYaw ?? yaw;
            speedKmh = (segDist / (p1.t - p0.t)) * 3.6;
            distanceMeters = (p0.dist || 0) + segDist * alpha;
          } else {
            x = p0.x;
            z = p0.z;
            yaw = p0.yaw || 0;
            turretYaw = p0.turretYaw ?? yaw;
            distanceMeters = p0.dist || 0;
          }
        } else {
          x = p0.x;
          z = p0.z;
          yaw = p0.yaw || 0;
          turretYaw = p0.turretYaw ?? yaw;
          distanceMeters = p0.dist || 0;
        }
      } else if (isAlly) {
        // Show ally spawn position before first packet
        const first = posList[0];
        x = first.x;
        z = first.z;
        yaw = first.yaw || 0;
        turretYaw = first.turretYaw ?? yaw;
        hasPosition = true;
        spotted = alive;
      }
    }

    tankStates.push({
      id: v.id,
      vehicle: v,
      isAlly,
      x,
      z,
      yaw,
      turretYaw,
      hp: alive ? hp : 0,
      maxHp: v.maxHp,
      alive,
      spotted,
      hasPosition,
      speedKmh: Math.min(95, Math.round(speedKmh)),
      distanceMeters: Math.round(distanceMeters),
      kills: killsByVehicle.get(v.id) || 0,
    });
  }

  // Recent shots within last 1.6s for tracer & damage popup rendering
  const recentShots = [];
  if (battle.shots && battle.shots.length > 0) {
    const endIdx = findLastIndexAtOrBefore(battle.shots, clampedT);
    for (let i = endIdx; i >= 0; i--) {
      const s = battle.shots[i];
      if (clampedT - s.t > 1.6) break;
      recentShots.push({ ...s, age: clampedT - s.t });
    }
  }

  // Current base capture progress per team
  const baseCap = { 1: 0, 2: 0 };
  if (battle.baseCaptures && battle.baseCaptures.length > 0) {
    const capIdx = findLastIndexAtOrBefore(battle.baseCaptures, clampedT);
    for (let i = 0; i <= capIdx; i++) {
      const bc = battle.baseCaptures[i];
      if (bc.team === 1 || bc.team === 2) {
        baseCap[bc.team] = bc.points;
      }
    }
  }

  return {
    t: clampedT,
    allyHp,
    enemyHp,
    allyMaxHp,
    enemyMaxHp,
    allyAlive,
    enemyAlive,
    hpDiff: allyHp - enemyHp,
    tanks: tankStates,
    recentShots,
    baseCap,
  };
}

function isValidMapCoord(x, z) {
  return (
    Number.isFinite(x) &&
    Number.isFinite(z) &&
    Math.abs(x) <= 1500 &&
    Math.abs(z) <= 1500 &&
    (Math.abs(x) > 0.001 || Math.abs(z) > 0.001)
  );
}
