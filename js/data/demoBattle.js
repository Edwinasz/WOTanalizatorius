/**
 * Deterministic, tactically realistic 15v15 Demo Battles for instant testing
 * without needing to upload a .wotreplay file.
 *
 * Produces the exact same BattleData schema as `parseWotReplay()`.
 */

import { resolveMapInfo } from './maps.js';
import { buildTeamHpTimeline } from '../parser/wotreplayParser.js';

function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const ROSTER_TEMPLATES = [
  // Allies (Team 1)
  { name: 'VytautasLT', clan: 'LTU', tank: 'Object 277', cls: 'heavyTank', maxHp: 2200, isPlayer: true },
  { name: 'SteelBison', clan: 'LTU', tank: 'IS-7', cls: 'heavyTank', maxHp: 2400, isPlatoon: true },
  { name: 'NordicBear', clan: 'BALT', tank: 'Super Conqueror', cls: 'heavyTank', maxHp: 2400 },
  { name: 'IronFist99', clan: '', tank: '60TP Lewandowskiego', cls: 'heavyTank', maxHp: 2600 },
  { name: 'Kestutis_K', clan: 'LTU', tank: 'Leopard 1', cls: 'mediumTank', maxHp: 1850 },
  { name: 'ShadowFox', clan: 'APEX', tank: 'Object 140', cls: 'mediumTank', maxHp: 1900 },
  { name: 'Mantas_EU', clan: '', tank: 'STB-1', cls: 'mediumTank', maxHp: 2000 },
  { name: 'VelvetThunder', clan: 'PRO', tank: 'Centurion AX', cls: 'mediumTank', maxHp: 1950 },
  { name: 'GhostScout', clan: 'LTU', tank: 'Manticore', cls: 'lightTank', maxHp: 1100 },
  { name: 'SpeedyEBR', clan: 'ZOOM', tank: 'Panhard EBR 105', cls: 'lightTank', maxHp: 1300 },
  { name: 'BushWookie', clan: '', tank: 'Grille 15', cls: 'AT-SPG', maxHp: 1800 },
  { name: 'SniperWolf', clan: 'SNIP', tank: 'Strv 103B', cls: 'AT-SPG', maxHp: 1800 },
  { name: 'BunkerBuster', clan: '', tank: 'T110E3', cls: 'AT-SPG', maxHp: 2050 },
  { name: 'ViperStrike', clan: '', tank: 'Object 268/4', cls: 'AT-SPG', maxHp: 2000 },
  { name: 'SkyRain261', clan: '', tank: 'Object 261', cls: 'SPG', maxHp: 510 },
];

const ENEMY_TEMPLATES = [
  { name: 'PanzerKing', clan: 'GER', tank: 'Maus', cls: 'heavyTank', maxHp: 3000 },
  { name: 'RedHammer', clan: 'IRON', tank: 'IS-4', cls: 'heavyTank', maxHp: 2500 },
  { name: 'CzechMate', clan: 'CZSK', tank: 'Vz. 55', cls: 'heavyTank', maxHp: 2100 },
  { name: 'KranMaster', clan: 'SE', tank: 'Kranvagn', cls: 'heavyTank', maxHp: 2200 },
  { name: 'BlitzKrieg', clan: 'GER', tank: 'E 50 M', cls: 'mediumTank', maxHp: 2050 },
  { name: 'PastaPower', clan: 'ITA', tank: 'Progetto 65', cls: 'mediumTank', maxHp: 1900 },
  { name: 'RedComet', clan: '', tank: 'CS-63', cls: 'mediumTank', maxHp: 2000 },
  { name: 'DarkKnight', clan: 'PL', tank: 'TVP T 50/51', cls: 'mediumTank', maxHp: 1800 },
  { name: 'EagleEye', clan: 'SCOUT', tank: 'T-100 LT', cls: 'lightTank', maxHp: 1500 },
  { name: 'WheelieBoy', clan: '', tank: 'Panhard EBR 105', cls: 'lightTank', maxHp: 1300 },
  { name: 'DeathStar', clan: 'UK', tank: 'FV4005', cls: 'AT-SPG', maxHp: 1850 },
  { name: 'JagdGod', clan: 'GER', tank: 'Jg.Pz. E 100', cls: 'AT-SPG', maxHp: 2200 },
  { name: 'HiddenBlade', clan: '', tank: 'Strv 103B', cls: 'AT-SPG', maxHp: 1800 },
  { name: 'MinotaurX', clan: 'ITA', tank: 'Minotauro', cls: 'AT-SPG', maxHp: 2100 },
  { name: 'ArtyClick', clan: '', tank: 'ConquerorGC', cls: 'SPG', maxHp: 550 },
];

function getScenarioWaypoints(scenario, cls, team, laneIdx, rng) {
  const jitter = () => (rng() - 0.5) * 35;

  if (scenario === 'himmelsdorf') {
    // 700x700 city map [-350..350]
    const sign = team === 1 ? -1 : 1; // Team 1 south (-z), Team 2 north (+z)
    const startZ = sign * 265 + jitter() * 0.4;
    const startX = -50 + (laneIdx - 2) * 30;
    if (cls === 'heavyTank') {
      // Banana alley (east-ish x=100..150) & hill (x=255)
      const goHill = laneIdx % 2 === 0;
      const laneX = goHill ? 250 + jitter() * 0.5 : 105 + jitter() * 0.5;
      return [
        { t: 0, x: startX, z: startZ },
        { t: 45, x: laneX, z: sign * 120 + jitter() * 0.4 },
        { t: 120, x: laneX, z: sign * 25 + jitter() * 0.5 },
        { t: 220, x: laneX - sign * 20, z: -sign * 45 + jitter() * 0.5 },
        { t: 330, x: -35 + jitter(), z: -sign * 210 + jitter() * 0.5 },
      ];
    }
    if (cls === 'mediumTank' || cls === 'lightTank') {
      const goRails = laneIdx % 2 === 0;
      const laneX = goRails ? -220 + jitter() * 0.6 : 240 + jitter() * 0.5;
      return [
        { t: 0, x: startX, z: startZ },
        { t: 35, x: laneX, z: sign * 90 + jitter() * 0.5 },
        { t: 110, x: laneX + (goRails ? 30 : -20), z: -sign * 10 + jitter() },
        { t: 210, x: -60 + jitter(), z: -sign * 130 + jitter() },
        { t: 320, x: -40 + jitter(), z: -sign * 240 + jitter() * 0.5 },
      ];
    }
    if (cls === 'SPG') {
      return [
        { t: 0, x: -240 + jitter() * 0.4, z: sign * 290 },
        { t: 60, x: -270 + jitter() * 0.4, z: sign * 305 },
        { t: 330, x: -265 + jitter() * 0.4, z: sign * 300 },
      ];
    }
    // TDs cover rails & center square
    return [
      { t: 0, x: startX, z: startZ },
      { t: 50, x: -150 + laneIdx * 55, z: sign * 145 + jitter() * 0.4 },
      { t: 180, x: -120 + laneIdx * 50, z: sign * 50 + jitter() * 0.5 },
      { t: 310, x: -30 + jitter(), z: -sign * 160 + jitter() * 0.5 },
    ];
  }

  // Default: Prokhorovka 1000x1000 [-500..500]
  // Team 1 North (+z ~ 390), Team 2 South (-z ~ -390)
  const sign = team === 1 ? 1 : -1;
  const startZ = sign * 385 + jitter() * 0.4;
  const startX = -70 + (laneIdx - 2) * 45;

  if (cls === 'lightTank') {
    // Classic 1-2 line bush scout (x ~ -380) & mid ridge runner (x ~ -60)
    const isBush = laneIdx === 0;
    return [
      { t: 0, x: startX, z: startZ },
      { t: 35, x: isBush ? -385 + jitter() * 0.4 : -65 + jitter(), z: sign * 110 + jitter() },
      { t: 130, x: isBush ? -380 + jitter() * 0.3 : -40 + jitter(), z: sign * 25 + jitter() },
      { t: 260, x: isBush ? -375 + jitter() * 0.4 : 45 + jitter(), z: -sign * 95 + jitter() },
      { t: 410, x: -80 + jitter(), z: -sign * 340 + jitter() * 0.6 },
    ];
  }

  if (cls === 'heavyTank') {
    // Center ridge / railway crossing (x ~ -90..60)
    const railX = -95 + laneIdx * 48 + jitter() * 0.4;
    return [
      { t: 0, x: startX, z: startZ },
      { t: 55, x: railX, z: sign * 165 + jitter() * 0.5 },
      { t: 165, x: railX + jitter() * 0.5, z: sign * 45 + jitter() * 0.6 },
      { t: 295, x: railX + 20 + jitter() * 0.6, z: -sign * 120 + jitter() * 0.7 },
      { t: 420, x: -55 + jitter(), z: -sign * 355 + jitter() * 0.6 },
    ];
  }

  if (cls === 'mediumTank') {
    // East Hill (x ~ 330..410) & Mid support
    const onHill = laneIdx < 2;
    const laneX = onHill ? 355 + jitter() * 0.6 : 115 + jitter() * 0.8;
    return [
      { t: 0, x: startX, z: startZ },
      { t: 45, x: laneX, z: sign * 170 + jitter() * 0.6 },
      { t: 155, x: laneX + (onHill ? 25 : -25), z: sign * 10 + jitter() * 0.8 },
      { t: 280, x: onHill ? 290 + jitter() : 40 + jitter(), z: -sign * 165 + jitter() * 0.7 },
      { t: 420, x: -30 + jitter(), z: -sign * 360 + jitter() * 0.6 },
    ];
  }

  if (cls === 'AT-SPG') {
    // 1-2 line sniper forest (x ~ -415) & hill sniper nest (x ~ 220)
    const onWest = laneIdx < 2;
    const laneX = onWest ? -415 + jitter() * 0.4 : 210 + jitter() * 0.6;
    return [
      { t: 0, x: startX, z: startZ },
      { t: 55, x: laneX, z: sign * 290 + jitter() * 0.5 },
      { t: 210, x: laneX + jitter() * 0.4, z: sign * 185 + jitter() * 0.6 },
      { t: 340, x: laneX + (onWest ? 80 : -60), z: -sign * 80 + jitter() * 0.7 },
      { t: 420, x: -90 + jitter(), z: -sign * 320 + jitter() * 0.6 },
    ];
  }

  // SPG sits in corner A2 / K2
  return [
    { t: 0, x: -350 + jitter() * 0.5, z: sign * 440 },
    { t: 65, x: -410 + jitter() * 0.4, z: sign * 455 },
    { t: 420, x: -405 + jitter() * 0.4, z: sign * 450 },
  ];
}

function samplePath(waypoints, deathTime, duration, rng) {
  const positions = [];
  const endT = deathTime !== null ? Math.min(deathTime, duration) : duration;
  const step = 3; // sample every 3 seconds for silky interpolation
  let cumDist = 0;

  for (let t = 0; t <= endT; t += step) {
    // Find segment
    let segIdx = 0;
    while (segIdx < waypoints.length - 2 && waypoints[segIdx + 1].t < t) {
      segIdx++;
    }
    const w0 = waypoints[segIdx];
    const w1 = waypoints[Math.min(segIdx + 1, waypoints.length - 1)];
    const span = Math.max(1, w1.t - w0.t);
    const rawAlpha = Math.max(0, Math.min(1, (t - w0.t) / span));
    // Smoothstep easing for natural acceleration/deceleration
    const alpha = rawAlpha * rawAlpha * (3 - 2 * rawAlpha);

    const x = w0.x + (w1.x - w0.x) * alpha + Math.sin(t * 0.08 + segIdx) * 4;
    const z = w0.z + (w1.z - w0.z) * alpha + Math.cos(t * 0.07 + segIdx) * 4;

    let yaw = 0;
    if (positions.length > 0) {
      const prev = positions[positions.length - 1];
      const dx = x - prev.x;
      const dz = z - prev.z;
      const d = Math.hypot(dx, dz);
      cumDist += d;
      yaw = d > 0.3 ? Math.atan2(dx, dz) : prev.yaw;
    } else if (waypoints.length > 1) {
      yaw = Math.atan2(w1.x - w0.x, w1.z - w0.z);
    }

    positions.push({
      t,
      x: Math.round(x * 10) / 10,
      y: 12,
      z: Math.round(z * 10) / 10,
      yaw,
      turretYaw: yaw + (rng() - 0.5) * 0.35,
      source: 'aoi',
      dist: cumDist,
    });
  }

  return positions;
}

export function createDemoBattle(scenario = 'prokhorovka') {
  const isHimm = scenario === 'himmelsdorf';
  const mapId = isHimm ? '04_himmelsdorf' : '05_prohorovka';
  const duration = isHimm ? 340 : 430;
  const rng = createRng(isHimm ? 424242 : 13371337);
  const mapInfo = resolveMapInfo(mapId);

  const vehicles = [];
  const vehiclesById = new Map();

  // Assign deterministic death times so battle has a realistic 15:9 victory arc
  const allyDeaths = [null, null, 245, 195, null, 310, 165, null, 130, 275, null, 220, null, 290, null];
  const enemyDeaths = [285, 210, 148, 320, 185, 255, 118, 298, 92, 162, 232, 340, 268, 308, 330];

  const buildTeam = (templates, team, deathTable, idBase) => {
    const classCounts = {};
    templates.forEach((tpl, idx) => {
      const laneIdx = classCounts[tpl.cls] || 0;
      classCounts[tpl.cls] = laneIdx + 1;

      const rawDeath = deathTable[idx];
      const deathTime =
        rawDeath !== null ? Math.min(duration - 5, Math.round((rawDeath / 350) * duration)) : null;

      const waypoints = getScenarioWaypoints(scenario, tpl.cls, team, laneIdx, rng);
      const positions = samplePath(waypoints, deathTime, duration, rng);
      const id = idBase + idx + 1;

      const vehicle = {
        id,
        name: tpl.name,
        clan: tpl.clan,
        team,
        vehicleType: `demo:${tpl.tank.replace(/\s+/g, '_')}`,
        tankName: tpl.tank,
        nation: 'demo',
        vehicleClass: tpl.cls,
        maxHp: tpl.maxHp,
        isPlayer: Boolean(tpl.isPlayer),
        isPlatoon: Boolean(tpl.isPlatoon),
        prebattleId: tpl.isPlayer || tpl.isPlatoon ? 1 : 0,
        accountDBID: id,
        positions,
        hpEvents: [{ t: 0, hp: tpl.maxHp }],
        deathTime,
        killerId: null,
        stats: {
          damageDealt: 0,
          damageAssistedRadio: Math.round(rng() * (tpl.cls === 'lightTank' ? 4200 : 1100)),
          damageAssistedTrack: Math.round(rng() * 700),
          damageBlockedByArmor:
            tpl.cls === 'heavyTank' ? Math.round(800 + rng() * 2800) : Math.round(rng() * 650),
          damageReceived: 0,
          kills: 0,
          shots: 0,
          directHits: 0,
          piercings: 0,
          spotted: tpl.cls === 'lightTank' ? Math.round(3 + rng() * 5) : Math.round(rng() * 3),
          xp: 0,
          mileage: Math.round(positions[positions.length - 1]?.dist || 0),
          lifeTime: deathTime ?? duration,
          finalHp: tpl.maxHp,
          survived: deathTime === null,
        },
      };

      vehicles.push(vehicle);
      vehiclesById.set(id, vehicle);
    });
  };

  buildTeam(ROSTER_TEMPLATES, 1, allyDeaths, 1000);
  buildTeam(ENEMY_TEMPLATES, 2, enemyDeaths, 2000);

  // Simulate realistic combat exchanges (HP drops, shots, kills)
  const events = [];
  const shots = [];
  const allies = vehicles.filter((v) => v.team === 1);
  const enemies = vehicles.filter((v) => v.team === 2);

  function posAt(v, t) {
    const arr = v.positions;
    if (!arr.length) return { x: 0, z: 0 };
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].t <= t) return arr[i];
    }
    return arr[0];
  }

  for (const victim of vehicles) {
    const attackers = victim.team === 1 ? enemies : allies;
    const isDead = victim.deathTime !== null;
    const targetFinalHp = isDead ? 0 : Math.round(victim.maxHp * (0.28 + rng() * 0.65));
    let curHp = victim.maxHp;
    const endT = isDead ? victim.deathTime : duration - 12;
    const hitCount = isDead ? 4 + Math.floor(rng() * 3) : Math.floor(rng() * 3);

    for (let h = 0; h < hitCount; h++) {
      const progress = (h + 1) / (hitCount + (isDead ? 0 : 1));
      const hitT = Math.max(
        32,
        Math.min(endT, Math.round(32 + progress * (endT - 32)))
      );
      const aliveAttackers = attackers.filter(
        (a) => a.deathTime === null || a.deathTime > hitT
      );
      const attacker =
        aliveAttackers[Math.floor(rng() * aliveAttackers.length)] || attackers[0];

      const isFinalBlow = isDead && h === hitCount - 1;
      const dmg = isFinalBlow
        ? curHp
        : Math.min(curHp - targetFinalHp, Math.max(220, Math.round((curHp - targetFinalHp) / (hitCount - h) * (0.85 + rng() * 0.3))));

      if (dmg <= 0) continue;
      curHp = Math.max(0, curHp - dmg);
      victim.hpEvents.push({ t: hitT, hp: curHp });
      victim.stats.damageReceived += dmg;

      attacker.stats.damageDealt += dmg;
      attacker.stats.shots += 1 + (rng() > 0.65 ? 1 : 0);
      attacker.stats.directHits += 1;
      attacker.stats.piercings += 1;

      const aPos = posAt(attacker, hitT);
      const vPos = posAt(victim, hitT);
      shots.push({
        t: hitT,
        attackerId: attacker.id,
        targetId: victim.id,
        x1: aPos.x,
        z1: aPos.z,
        x2: vPos.x,
        z2: vPos.z,
        damage: dmg,
        isTracer: false,
      });

      if (isFinalBlow) {
        victim.killerId = attacker.id;
        attacker.stats.kills += 1;
        events.push({
          t: hitT,
          type: 'kill',
          victimId: victim.id,
          killerId: attacker.id,
          reason: 0,
        });
      }
    }
    victim.stats.finalHp = curHp;
    victim.stats.xp = Math.round(
      320 +
        victim.stats.damageDealt * 0.24 +
        victim.stats.damageAssistedRadio * 0.12 +
        victim.stats.kills * 180 +
        (victim.team === 1 ? 350 : 0)
    );
  }

  // Add realistic chat messages and a late-game base capture pressure sequence
  const chatMessages = isHimm
    ? [
        { t: 18, text: 'VytautasLT (Object 277): Heavies push hill + banana!' },
        { t: 125, text: 'SteelBison (IS-7): Hill is ours, pushing down north!' },
        { t: 240, text: 'Kestutis_K (Leopard 1): Cleaning up rails, gg' },
      ]
    : [
        { t: 14, text: 'GhostScout (Manticore): Taking E1 bush, watch 1-2 line' },
        { t: 96, text: 'VytautasLT (Object 277): Nice spot! Pushing mid ridge' },
        { t: 235, text: 'Kestutis_K (Leopard 1): Hill cleared, crossfire ready' },
        { t: 360, text: 'SteelBison (IS-7): Push cap / finish last TDs!' },
      ];

  for (const cm of chatMessages) {
    events.push({ t: cm.t, type: 'chat', text: cm.text });
  }

  const baseCaptures = [];
  const capStart = duration - 55;
  for (let i = 0; i <= 35; i++) {
    baseCaptures.push({
      t: capStart + i,
      team: 2,
      baseId: 1,
      points: Math.min(72, i * 2),
      invaders: i > 12 ? 2 : 1,
    });
  }

  events.sort((a, b) => a.t - b.t);
  shots.sort((a, b) => a.t - b.t);

  const teamHpTimeline = buildTeamHpTimeline(vehicles, duration, 1);

  // Build rich personal telemetry for Demo POV player (Object 277) including realistic SPG hit
  const pov = vehicles.find((v) => v.isPlayer) || vehicles[0];
  const enemyArty = enemies.find((v) => v.vehicleClass === 'SPG');
  const totalTeamDmg = Math.max(
    1,
    allies.reduce((s, v) => s + v.stats.damageDealt, 0)
  );
  const personalTelemetry = {
    playerEntityId: pov.id,
    movingAvgDamage: 2450,
    damageRating: 78,
    percentFromTotalTeamDamage: (pov.stats.damageDealt / totalTeamDmg) * 100,
    percentFromSecondBestDamage: 115,
    damageReceivedFromInvisibles: isHimm ? 0 : 490,
    explosionHitsReceived: isHimm ? 1 : 2,
    directHitsReceived: 5,
    piercingsReceived: 3,
    noDamageDirectHitsReceived: 2,
    potentialDamageReceived: pov.stats.damageReceived + pov.stats.damageBlockedByArmor,
    sniperDamageDealt: 440,
    damagedCount: 5,
    artyDamageReceived: isHimm ? 165 : 385,
    artyHitsReceived: isHimm ? 1 : 2,
    artyStunCount: isHimm ? 1 : 2,
    artyStunDuration: isHimm ? 11.5 : 24.0,
    tdDamageReceived: 520,
    enemyInteractions: enemyArty
      ? [
          {
            enemyId: enemyArty.id,
            tankName: enemyArty.tankName,
            playerName: enemyArty.name,
            vehicleClass: 'SPG',
            damageDealt: 0,
            damageReceived: isHimm ? 165 : 385,
            damageBlocked: 0,
            directHitsReceived: isHimm ? 1 : 2,
            noDamageHitsReceived: 0,
            ricochetsReceived: 0,
            directHitsDealt: 0,
            piercingsDealt: 0,
            explosionHits: isHimm ? 1 : 2,
            critsDealt: 0,
            killedTarget: false,
          },
        ]
      : [],
  };

  return {
    source: 'demo',
    fileName: isHimm ? 'demo_himmelsdorf.wotreplay' : 'demo_prokhorovka.wotreplay',
    meta: {
      mapName: mapId,
      mapDisplayName: mapInfo.nameEn,
      gameplayId: isHimm ? 'domination' : 'ctf',
      battleType: 1,
      dateTime: '15.12.2026 16:00:00',
      regionCode: 'EU',
      clientVersion: 'Demo 2.4',
      playerName: 'VytautasLT',
      playerVehicle: 'Object 277',
      playerEntityId: 1001,
      playerTeam: 1,
      winnerTeam: 1,
      result: 'victory',
      finishReason: 1,
      duration,
    },
    map: mapInfo,
    vehicles,
    vehiclesById,
    events,
    shots,
    baseCaptures,
    chatMessages,
    teamHpTimeline,
    personalTelemetry,
    diagnostics: {
      fileName: isHimm ? 'demo_himmelsdorf.wotreplay' : 'demo_prokhorovka.wotreplay',
      fileSizeBytes: 0,
      jsonBlockCount: 2,
      hasBattleResults: true,
      clientVersion: 'Demo Simulation',
      decryptedBytes: 0,
      inflatedBytes: 0,
      totalPackets: vehicles.reduce((s, v) => s + v.positions.length, 0) + shots.length,
      packetCounts: { '0x0a': vehicles.reduce((s, v) => s + v.positions.length, 0), '0x08': shots.length },
      positionSamples: vehicles.reduce((s, v) => s + v.positions.length, 0),
      minimapPositionSamples: 0,
      arenaUpdates: events.length,
      healthEvents: shots.length,
      killEvents: events.filter((e) => e.type === 'kill').length,
      chatMessages: chatMessages.length,
      warnings: [],
    },
  };
}
