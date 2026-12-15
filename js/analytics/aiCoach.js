/**
 * Hybrid AI Coach for World of Tanks 2D Replay Analyzer:
 *  1. Instant Local Tactical Telemetry Coach (0 latency, no API key required):
 *     - Class-aware 1.0–10.0 performance rating across 5 sub-dimensions
 *     - Timestamped personal mistakes / areas to improve ("Tavo minusai")
 *     - Timestamped uncontrollable external factors ("Kas nepriklausė nuo tavęs":
 *       artillery shelling & stun, invisible bush snipers, 1v3+ focus fire,
 *       team flank collapse / severe HP deficit, weak teammate contribution,
 *       base capture pressure)
 *     - Key strengths ("Kas pavyko puikiai")
 *  2. Optional Gemini LLM Deep Coach (via user-provided Gemini API key stored
 *     only in browser localStorage).
 */

import { worldToGridCell } from '../data/maps.js';
import { findLastIndexAtOrBefore } from '../parser/wotreplayParser.js';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function posAtTime(vehicle, t) {
  const arr = vehicle?.positions;
  if (!arr || arr.length === 0) return null;
  const idx = findLastIndexAtOrBefore(arr, t);
  return arr[Math.max(0, idx)];
}

/**
 * Evaluates the POV player's battle performance and separates controllable
 * mistakes from external factors outside the player's control.
 *
 * @param {object} battle - Parsed BattleData
 * @param {'lt'|'en'} [lang='lt']
 */
export function evaluateBattleCoach(battle, lang = 'lt') {
  const isLt = lang !== 'en';
  const playerTeam = battle.meta.playerTeam || 1;
  const player =
    battle.vehicles.find((v) => v.isPlayer) ||
    battle.vehicles.find((v) => v.id === battle.meta.playerEntityId) ||
    battle.vehicles.find((v) => v.team === playerTeam) ||
    battle.vehicles[0];

  if (!player) {
    return null;
  }

  const st = player.stats;
  const pt = battle.personalTelemetry || null;
  const cls = player.vehicleClass || 'mediumTank';
  const maxHp = Math.max(1, player.maxHp);
  const duration = Math.max(1, battle.meta.duration);

  const allies = battle.vehicles.filter((v) => v.team === playerTeam);
  const enemies = battle.vehicles.filter((v) => v.team !== playerTeam);

  const totalTeamDmg = Math.max(
    1,
    allies.reduce((sum, v) => sum + (v.stats.damageDealt || 0), 0)
  );
  const teamDamageShare =
    pt?.percentFromTotalTeamDamage > 0
      ? pt.percentFromTotalTeamDamage
      : (st.damageDealt / totalTeamDmg) * 100;

  const assistTotal = (st.damageAssistedRadio || 0) + (st.damageAssistedTrack || 0);
  const combinedDmg = st.damageDealt + assistTotal;
  const dmgRatio = st.damageDealt / maxHp;
  const assistRatio = assistTotal / maxHp;
  const blockedRatio = st.damageBlockedByArmor / maxHp;
  const hitRate = st.shots > 0 ? st.directHits / st.shots : 0;
  const penRate = st.directHits > 0 ? st.piercings / st.directHits : 0;

  // ==========================================================================
  // 1. Sub-Scores (0..10) & Class-Weighted 1.0–10.0 Rating
  // ==========================================================================

  // Firepower (0..10): 1.0x HP -> ~6.3, 2.0x HP -> ~8.6, 3.0x+ HP -> 9.8–10.0
  let firepowerScore = clamp(2.0 + Math.pow(dmgRatio, 0.72) * 4.3, 1.0, 9.7);
  if (teamDamageShare >= 25) firepowerScore += 0.35;
  if (pt?.movingAvgDamage > 0 && st.damageDealt >= pt.movingAvgDamage * 1.6) {
    firepowerScore += 0.25;
  }
  firepowerScore = clamp(firepowerScore, 1.0, 10.0);

  // Assist & Recon (0..10)
  const expectedAssist =
    cls === 'lightTank' ? 1.6 : cls === 'mediumTank' ? 0.7 : cls === 'SPG' ? 1.1 : 0.4;
  const spotBonus = Math.min(2.5, (st.spotted || 0) * (cls === 'lightTank' ? 0.55 : 0.4));
  const assistScore = clamp(
    2.5 + (assistRatio / expectedAssist) * 5.2 + spotBonus,
    1.5,
    10.0
  );

  // Survival & Armor Use (0..10)
  const survivalFrac = clamp((player.deathTime ?? st.lifeTime ?? duration) / duration, 0, 1);
  let survivalScore = st.survived ? 7.6 : 2.5 + survivalFrac * 4.5;
  if (cls === 'heavyTank' || cls === 'AT-SPG') {
    const armorEfficiency =
      st.damageBlockedByArmor /
      Math.max(1, st.damageBlockedByArmor + (st.damageReceived || maxHp * 0.5));
    survivalScore += (armorEfficiency - 0.28) * 3.8 + Math.min(1.4, blockedRatio * 0.9);
  } else if (st.survived && (st.finalHp ?? maxHp) > maxHp * 0.35) {
    survivalScore += 1.2;
  }

  // Detect rapid early HP loss window & clutch low-HP survival
  const hpDropWindow = findSteepestHpDrop(player, battle.map.bounds);
  let clutchLowHpSeconds = 0;
  if (player.hpEvents?.length) {
    const lowEv = player.hpEvents.find((e) => e.hp > 0 && e.hp <= maxHp * 0.15);
    if (lowEv) {
      const endAlive = player.deathTime ?? duration;
      clutchLowHpSeconds = Math.max(0, endAlive - lowEv.t);
    }
  }
  if (hpDropWindow && hpDropWindow.lostFrac >= 0.75 && hpDropWindow.endT < duration * 0.5) {
    // Penalize losing >75% HP early, partially offset if player survived long afterward
    survivalScore -= clutchLowHpSeconds > 240 ? 0.7 : 1.6;
  }
  survivalScore = clamp(survivalScore, 1.0, 10.0);

  // Gunnery Discipline (0..10)
  let gunneryScore = 6.0;
  if (st.shots >= 3) {
    gunneryScore = clamp(
      1.8 + hitRate * 4.2 + penRate * 4.2 - (st.shots >= 8 && penRate < 0.65 ? 0.6 : 0),
      1.5,
      10.0
    );
  }

  // Match Impact & Clutch (0..10)
  const teamPeakDeficit = findPeakTeamDeficit(battle.teamHpTimeline);
  const comebackWin =
    battle.meta.result === 'victory' && teamPeakDeficit.minDiff <= -3000;
  let impactScore = clamp(
    3.2 +
      st.kills * 1.15 +
      (teamDamageShare / 30) * 2.4 +
      (battle.meta.result === 'victory' ? 1.1 : 0) +
      (comebackWin ? 0.9 : 0),
    1.0,
    10.0
  );

  // Class-specific weighting
  const weights =
    cls === 'lightTank'
      ? { fp: 0.24, as: 0.36, sv: 0.18, gn: 0.08, im: 0.14 }
      : cls === 'heavyTank'
        ? { fp: 0.38, as: 0.06, sv: 0.22, gn: 0.12, im: 0.22 }
        : cls === 'AT-SPG'
          ? { fp: 0.42, as: 0.06, sv: 0.18, gn: 0.16, im: 0.18 }
          : cls === 'SPG'
            ? { fp: 0.36, as: 0.24, sv: 0.1, gn: 0.12, im: 0.18 }
            : { fp: 0.34, as: 0.16, sv: 0.18, gn: 0.12, im: 0.2 }; // mediumTank

  let rawOverall =
    firepowerScore * weights.fp +
    assistScore * weights.as +
    survivalScore * weights.sv +
    gunneryScore * weights.gn +
    impactScore * weights.im;

  // Exceptional hard-carry bonus (e.g. >3x own HP & >28% of whole team's damage)
  if (dmgRatio >= 2.8 && teamDamageShare >= 28) {
    rawOverall = Math.max(rawOverall, 9.1);
  }
  const overallScore = Math.round(clamp(rawOverall, 1.0, 9.9) * 10) / 10;

  const gradeInfo = getGradeVerdict(overallScore, isLt);

  // ==========================================================================
  // 2. Controllable Mistakes / Areas to Improve ("Tavo minusai")
  // ==========================================================================
  const minuses = [];

  // Minus A: Steep HP bleed / bad trade against a specific Nemesis tank
  const nemesis = pt?.enemyInteractions?.find((e) => e.damageReceived >= maxHp * 0.45);
  if (nemesis && hpDropWindow && hpDropWindow.lostHp >= maxHp * 0.5) {
    minuses.push({
      severity: 'high',
      timestamp: hpDropWindow.startT,
      timeLabel: fmtTime(hpDropWindow.startT),
      title: isLt
        ? `Sunkus HP apsikeitimas prieš ${nemesis.tankName} (${hpDropWindow.grid})`
        : `Unfavorable HP trade vs ${nemesis.tankName} (${hpDropWindow.grid})`,
      detail: isLt
        ? `Nuo ${fmtTime(hpDropWindow.startT)} iki ${fmtTime(hpDropWindow.endT)} ties ${hpDropWindow.grid} praradai ${hpDropWindow.lostHp.toLocaleString()} HP. Priešo ${nemesis.tankName}${nemesis.playerName ? ` (${nemesis.playerName})` : ''} pataikė ${nemesis.directHitsReceived} k. ir atėmė ${nemesis.damageReceived.toLocaleString()} HP (${nemesis.damageBlocked} blokuota prieš jį) — trūko aštresnio bokštelio/korpuso kampavimo tarp šūvių.`
        : `Between ${fmtTime(hpDropWindow.startT)} and ${fmtTime(hpDropWindow.endT)} at ${hpDropWindow.grid}, you lost ${hpDropWindow.lostHp.toLocaleString()} HP. Enemy ${nemesis.tankName} landed ${nemesis.directHitsReceived} hits for ${nemesis.damageReceived.toLocaleString()} dmg (${nemesis.damageBlocked} blocked) — angle turret/hull more aggressively between reloads.`,
    });
  } else if (hpDropWindow && hpDropWindow.lostFrac >= 0.55) {
    minuses.push({
      severity: 'high',
      timestamp: hpDropWindow.startT,
      timeLabel: fmtTime(hpDropWindow.startT),
      title: isLt
        ? `Greitas ${hpDropWindow.lostHp.toLocaleString()} HP praradimas ties ${hpDropWindow.grid}`
        : `Rapid ${hpDropWindow.lostHp.toLocaleString()} HP bleed at ${hpDropWindow.grid}`,
      detail: isLt
        ? `Per ${Math.round(hpDropWindow.endT - hpDropWindow.startT)} s (${fmtTime(hpDropWindow.startT)}–${fmtTime(hpDropWindow.endT)}) netekai ${Math.round(hpDropWindow.lostFrac * 100)}% savo tanko HP ir likai tik su ${hpDropWindow.endHp} HP. Ankstyvas gyvybių išsaugojimas leistų laisviau spausti mūšio pabaigoje.`
        : `Within ${Math.round(hpDropWindow.endT - hpDropWindow.startT)}s (${fmtTime(hpDropWindow.startT)}–${fmtTime(hpDropWindow.endT)}), you lost ${Math.round(hpDropWindow.lostFrac * 100)}% of your HP pool (down to ${hpDropWindow.endHp} HP). Preserving HP earlier gives far more trading freedom late-game.`,
    });
  }

  // Minus B: Non-penetrating shots / armor bounce leaks
  const nonPens = Math.max(0, st.directHits - st.piercings);
  if (st.directHits >= 6 && nonPens >= 3 && penRate < 0.82) {
    const avgAlpha = st.piercings > 0 ? Math.round(st.damageDealt / st.piercings) : 400;
    const missedPotential = nonPens * avgAlpha;
    minuses.push({
      severity: 'medium',
      timestamp: null,
      title: isLt
        ? `${nonPens} nepramušti pataikymai (${Math.round(penRate * 100)}% pramušimas)`
        : `${nonPens} non-penetrating hits (${Math.round(penRate * 100)}% pen rate)`,
      detail: isLt
        ? `Pataikei ${st.directHits} iš ${st.shots} šūvių, bet ${nonPens} pataikymai nepramušė šarvų (~${missedPotential.toLocaleString()} potencialios papildomos žalos). Prieš gerai šarvuotus taikinius verta ilgiau suvesti į silpnąsias vietas arba perjungti sviedinio tipą.`
        : `You connected ${st.directHits} of ${st.shots} shots, but ${nonPens} hits failed to penetrate (~${missedPotential.toLocaleString()} potential damage left on the table). Take an extra split-second on weakspots or switch shell types against angled armor.`,
    });
  }

  // Minus C: Low hit accuracy
  const missedShots = Math.max(0, st.shots - st.directHits);
  if (st.shots >= 6 && hitRate < 0.72) {
    minuses.push({
      severity: 'medium',
      timestamp: null,
      title: isLt
        ? `Žemas šūvių taiklumas (${Math.round(hitRate * 100)}%, ${missedShots} nepataikyta)`
        : `Low shot accuracy (${Math.round(hitRate * 100)}%, ${missedShots} missed)`,
      detail: isLt
        ? `${missedShots} iš ${st.shots} šūvių nepataikė į taikinį — dažniausiai tai lemia skuboti šūviai pilnai nesuvedus taikiklio judėjimo metu.`
        : `${missedShots} of ${st.shots} shots missed completely — usually caused by firing on the move before letting the dispersion bloom settle.`,
    });
  }

  // Minus D: Heavy tank low armor blocking efficiency
  if (
    cls === 'heavyTank' &&
    st.damageReceived >= maxHp * 0.65 &&
    st.damageBlockedByArmor < st.damageReceived * 0.45
  ) {
    minuses.push({
      severity: 'medium',
      timestamp: hpDropWindow?.startT ?? null,
      timeLabel: hpDropWindow ? fmtTime(hpDropWindow.startT) : null,
      title: isLt
        ? `Santykis tarp blokuotos ir gautos žalos (${st.damageBlockedByArmor.toLocaleString()} vs ${st.damageReceived.toLocaleString()})`
        : `Blocked vs received damage ratio (${st.damageBlockedByArmor.toLocaleString()} vs ${st.damageReceived.toLocaleString()})`,
      detail: isLt
        ? `Šarvais atmušei ${st.damageBlockedByArmor.toLocaleString()} žalos, tačiau praleidai ${st.damageReceived.toLocaleString()}. Su sunkiuoju tanku naudinga išnaudoti „sidescraping“ kampą nuo pastatų ir nusukti bokštelį ~20–25° kol užsitaisai.`
        : `Your armor blocked ${st.damageBlockedByArmor.toLocaleString()} damage against ${st.damageReceived.toLocaleString()} taken. Sidescraping off hard cover and angling your turret ~20–25° while reloading significantly cuts incoming penetrations.`,
    });
  }

  // Minus E: Isolated overextension (taking damage >175m from nearest living ally)
  const isolatedHit = findIsolatedDamageEvent(player, allies, battle.map.bounds);
  if (isolatedHit) {
    minuses.push({
      severity: 'medium',
      timestamp: isolatedHit.t,
      timeLabel: fmtTime(isolatedHit.t),
      title: isLt
        ? `Izoliuota pozicija be artimos paramos (${isolatedHit.grid})`
        : `Isolated engagement without nearby support (${isolatedHit.grid})`,
      detail: isLt
        ? `Ties ${fmtTime(isolatedHit.t)} (${isolatedHit.grid}) gavai žalos būdamas už ${isolatedHit.nearestAllyDist} m nuo artimiausio sąjungininko — priešai galėjo keistis HP be komandos draugų atsakomosios ugnies.`
        : `At ${fmtTime(isolatedHit.t)} (${isolatedHit.grid}), you traded HP ${isolatedHit.nearestAllyDist}m away from the nearest teammate, letting enemies peek without allied crossfire punishment.`,
    });
  }

  // Minus F: Zero assistance / zero track-assist opportunity
  if (assistTotal === 0 && (cls === 'lightTank' || cls === 'mediumTank')) {
    minuses.push({
      severity: 'high',
      timestamp: null,
      title: isLt ? 'Nulinė žvalgybos ir vikšrų asistavimo žala' : 'Zero spotting & tracking assistance',
      detail: isLt
        ? `Su ${cls === 'lightTank' ? 'lengvuoju' : 'vidutiniu'} tanku nesurinkai asistavimo žalos — ankstyvas patikimų krūmų užėmimas arba priešų vikšrų numušimas atvirose perėjose stipriai padidina komandos efektyvumą.`
        : `Playing a ${cls === 'lightTank' ? 'light' : 'medium'} tank with 0 assist leaves huge map control value unused — contest early vision bushes or go for drive-wheel tracking shots.`,
    });
  } else if (assistTotal === 0 && st.shots >= 12) {
    minuses.push({
      severity: 'low',
      timestamp: null,
      title: isLt ? '0 asistavimo per numuštus vikšrus' : '0 tracking assistance damage',
      detail: isLt
        ? `Per ${st.shots} šūvių nesurinkai vikšrų asistavimo žalos. Artimoje kovoje taikant į priekinį arba galinį varantįjį ratą galima vienu šūviu ir padaryti žalą, ir sustabdyti priešą sąjungininkų ugniai.`
        : `Across ${st.shots} shots you recorded 0 tracking assist. Aiming through the front drive wheel deals full HP damage while immobilizing enemies for allied follow-up shots.`,
    });
  }

  // Minus G: Low overall damage output
  if (dmgRatio < 0.75 && cls !== 'lightTank') {
    minuses.push({
      severity: 'high',
      timestamp: player.deathTime ?? null,
      timeLabel: player.deathTime ? fmtTime(player.deathTime) : null,
      title: isLt
        ? `Neišnaudotas tanko HP potencialas (${st.damageDealt.toLocaleString()} žalos / ${maxHp} HP)`
        : `Damage below own HP pool (${st.damageDealt.toLocaleString()} dmg / ${maxHp} HP)`,
      detail: isLt
        ? `Padarei ${Math.round(dmgRatio * 100)}% savo paties tanko gyvybių. Pagrindinis tikslas stabiliai auginti reitingą — išgyventi pakankamai ilgai, kad bent „atpirktum“ savo tanko HP.`
        : `You dealt ${Math.round(dmgRatio * 100)}% of your own HP pool. Staying alive past the initial 3-minute brawl is the single fastest way to consistently trade above 1.0× your HP.`,
    });
  }

  // ==========================================================================
  // 3. Uncontrollable External Factors ("Kas nepriklausė nuo tavęs")
  // ==========================================================================
  const externalFactors = [];

  // External A: Artillery Focus (SPG damage, splash hits, stun time)
  const enemySpgs = enemies.filter((v) => v.vehicleClass === 'SPG');
  const spgShotEvents = battle.shots.filter((s) => {
    if (s.targetId !== player.id) return false;
    const att = battle.vehiclesById.get(s.attackerId);
    return att?.vehicleClass === 'SPG';
  });
  const packetArtyDmg = spgShotEvents.reduce((s, x) => s + (x.damage || 0), 0);
  const artyDmg = Math.max(pt?.artyDamageReceived || 0, packetArtyDmg);
  const artyStunSec = pt?.artyStunDuration || 0;
  const explHits = pt?.explosionHitsReceived || 0;
  const firstArtyT = spgShotEvents[0]?.t ?? null;

  if (artyDmg > 0 || artyStunSec > 0) {
    const spgNames = (pt?.enemyInteractions || [])
      .filter((e) => e.vehicleClass === 'SPG' && (e.damageReceived > 0 || e.directHitsReceived > 0))
      .map((e) => e.tankName);
    const spgLabel = spgNames.length ? ` (${spgNames.join(', ')})` : '';

    externalFactors.push({
      impact: artyDmg >= 350 || artyStunSec >= 20 ? 'high' : 'medium',
      timestamp: firstArtyT,
      timeLabel: firstArtyT !== null ? fmtTime(firstArtyT) : null,
      title: isLt
        ? `Artilerijos fokusavimas${spgLabel}: −${artyDmg} HP${artyStunSec > 0 ? ` ir ${artyStunSec} s stun` : ''}`
        : `Artillery focus${spgLabel}: −${artyDmg} HP${artyStunSec > 0 ? ` & ${artyStunSec}s stun` : ''}`,
      detail: isLt
        ? `Priešų artilerija tau atėmė ${artyDmg} HP (${pt?.artyHitsReceived || spgShotEvents.length || 1} pataik.)${artyStunSec > 0 ? ` bei apsvaigino ${artyStunSec} sek. (${pt?.artyStunCount || 1} k.), priverstinai sumažindama tavo tanko taiklumą ir užsitaisymo greitį` : ''} — to visiškai išvengti aktyvioje pozicijoje neįmanoma.`
        : `Enemy SPGs stripped ${artyDmg} HP (${pt?.artyHitsReceived || spgShotEvents.length || 1} hits)${artyStunSec > 0 ? ` and stunned your crew for ${artyStunSec}s, degrading your reload and dispersion` : ''} while you contested an active position.`,
    });
  } else if (enemySpgs.length > 0 && explHits > 0) {
    externalFactors.push({
      impact: 'low',
      timestamp: null,
      title: isLt
        ? `Artilerijos / HE sprogimų spaudimas (${explHits} sprogimų smūgiai, ${enemySpgs.length} SPG mūšyje)`
        : `Artillery / HE splash pressure (${explHits} explosion hits, ${enemySpgs.length} SPGs in match)`,
      detail: isLt
        ? `Mūšyje dirbo ${enemySpgs.length} priešų artilerijos (${enemySpgs.map((s) => s.tankName).join(', ')}) ir patyrei ${explHits} HE/sprogimų poveikius, tačiau priedanga ir šarvai sėkmingai apsaugojo nuo tiesioginio SPG HP praradimo.`
        : `The match featured ${enemySpgs.length} enemy SPGs (${enemySpgs.map((s) => s.tankName).join(', ')}) and you absorbed ${explHits} HE splash impacts without losing raw HP thanks to armor and hard cover.`,
    });
  }

  // External B: Severe Team / Opposite-Flank Collapse
  if (teamPeakDeficit.minDiff <= -2500) {
    const earlyDeadAllies = allies.filter(
      (a) => !a.isPlayer && a.deathTime !== null && a.deathTime <= Math.min(210, duration * 0.35)
    );
    externalFactors.push({
      impact: teamPeakDeficit.minDiff <= -5000 ? 'high' : 'medium',
      timestamp: teamPeakDeficit.t,
      timeLabel: fmtTime(teamPeakDeficit.t),
      title: isLt
        ? `Komandos HP griūtis (${teamPeakDeficit.minDiff.toLocaleString()} HP deficitas)`
        : `Severe team HP deficit (${teamPeakDeficit.minDiff.toLocaleString()} HP behind)`,
      detail: isLt
        ? `Ties ${fmtTime(teamPeakDeficit.t)} tavo komanda atsiliko net ${Math.abs(teamPeakDeficit.minDiff).toLocaleString()} HP (${teamPeakDeficit.allyAlive} prieš ${teamPeakDeficit.enemyAlive} gyvus tankus)${earlyDeadAllies.length >= 2 ? `, o ${earlyDeadAllies.length} sąjungininkai krito per pirmas ~3 min.` : ''}. Kitų flangų praradimai nepriklausė nuo tavęs.`
        : `By ${fmtTime(teamPeakDeficit.t)}, your team fell ${Math.abs(teamPeakDeficit.minDiff).toLocaleString()} HP behind (${teamPeakDeficit.allyAlive} vs ${teamPeakDeficit.enemyAlive} tanks alive)${earlyDeadAllies.length >= 2 ? `, with ${earlyDeadAllies.length} allies eliminated in the opening ~3 minutes` : ''} on other sectors.`,
    });
  }

  // External C: Invisible / Unspotted Bush Snipers
  const invisDmg = pt?.damageReceivedFromInvisibles || 0;
  if (invisDmg >= 200) {
    externalFactors.push({
      impact: invisDmg >= 800 ? 'high' : 'medium',
      timestamp: null,
      title: isLt
        ? `Apšaudymas iš neaptiktų priešų (−${invisDmg.toLocaleString()} HP)`
        : `Damage from unspotted / invisible enemies (−${invisDmg.toLocaleString()} HP)`,
      detail: isLt
        ? `${invisDmg.toLocaleString()} HP praradai nuo priešų, kurių tavo komandos žvalgai tuo metu neapšvietė (dvigubi krūmai arba >445 m atstumas), todėl neturėjai galimybės iškart atsakyti ugnimi.`
        : `You took ${invisDmg.toLocaleString()} HP from unspotted enemies firing from beyond 445m or double-bush camo where allied recon provided no counter-vision.`,
    });
  }

  // External D: Multi-Enemy Focus Fire (1v3+ crossfire window)
  const focusWindow = findMultiEnemyFocusWindow(player.id, battle.shots, battle.vehiclesById);
  if (focusWindow && focusWindow.attackerNames.length >= 3) {
    externalFactors.push({
      impact: 'medium',
      timestamp: focusWindow.t,
      timeLabel: fmtTime(focusWindow.t),
      title: isLt
        ? `Kryžminė ugnis / fokusavimas (1 prieš ${focusWindow.attackerNames.length})`
        : `Outnumbered focus-fire (1 vs ${focusWindow.attackerNames.length} enemies)`,
      detail: isLt
        ? `Apie ${fmtTime(focusWindow.t)} tave vienu metu fokusavo ${focusWindow.attackerNames.length} skirtingi priešai (${focusWindow.attackerNames.join(', ')}) — kai keli priešai koordinuotai išvažiuoja vienu metu, vieno tanko DPM negali visų sustabdyti.`
        : `Around ${fmtTime(focusWindow.t)}, ${focusWindow.attackerNames.length} distinct enemy tanks (${focusWindow.attackerNames.join(', ')}) coordinated fire on your position simultaneously.`,
    });
  }

  // External E: Weak Teammate Carry Burden
  const lowImpactAllies = allies.filter(
    (a) => !a.isPlayer && a.vehicleClass !== 'lightTank' && a.stats.damageDealt < a.maxHp * 0.35
  );
  if (lowImpactAllies.length >= 4 || teamDamageShare >= 24) {
    externalFactors.push({
      impact: lowImpactAllies.length >= 6 ? 'high' : 'medium',
      timestamp: null,
      title: isLt
        ? `Netolygus komandos indėlis (${lowImpactAllies.length} sąjungininkai <35% savo HP žalos)`
        : `Heavy carry burden (${lowImpactAllies.length} teammates dealt <35% of their HP)`,
      detail: isLt
        ? `Net ${lowImpactAllies.length} komandos nariai padarė mažiau nei trečdalį savo tanko HP žalos, todėl tau teko nešti ${teamDamageShare.toFixed(1)}% visos 15 žaidėjų komandos ugnies krūvio.`
        : `${lowImpactAllies.length} teammates contributed less than 35% of their own HP in damage, forcing you to shoulder ${teamDamageShare.toFixed(1)}% of the entire 15-tank team's damage output.`,
    });
  }

  // External F: Base Capture Pressure on Slow Vehicle
  const allyCapEvents = (battle.baseCaptures || []).filter(
    (c) => c.team === playerTeam && c.invaders > 0
  );
  if (allyCapEvents.length > 0 && cls === 'heavyTank') {
    const firstCap = allyCapEvents[0];
    externalFactors.push({
      impact: 'low',
      timestamp: firstCap.t,
      timeLabel: fmtTime(firstCap.t),
      title: isLt
        ? `Priešų spaudimas į mūsų bazę (${fmtTime(firstCap.t)})`
        : `Enemy base-capture pressure (${fmtTime(firstCap.t)})`,
      detail: isLt
        ? `Ties ${fmtTime(firstCap.t)} priešai pradėjo imti jūsų bazę — vairuojant lėtą sunkųjį tanką kitame žemėlapio sektoriuje, laiku grįžti ginti bazės riboja maksimalus tanko greitis.`
        : `At ${fmtTime(firstCap.t)}, enemies began capturing your base — in a slow heavy tank committed to the main brawl, rotating back across the map is physically constrained by top speed.`,
    });
  }

  // ==========================================================================
  // 4. Positive Highlights / Strengths ("Kas pavyko puikiai")
  // ==========================================================================
  const strengths = [];

  if (dmgRatio >= 1.5) {
    const vsAvg =
      pt?.movingAvgDamage > 0
        ? isLt
          ? ` (${(st.damageDealt / pt.movingAvgDamage).toFixed(1)}× daugiau nei tavo vidurkis ${pt.movingAvgDamage.toLocaleString()}!)`
          : ` (${(st.damageDealt / pt.movingAvgDamage).toFixed(1)}× your ${pt.movingAvgDamage.toLocaleString()} moving average!)`
        : '';
    strengths.push({
      title: isLt
        ? `Dominuojanti žala: ${st.damageDealt.toLocaleString()} (${dmgRatio.toFixed(2)}× savo HP)`
        : `Dominant firepower: ${st.damageDealt.toLocaleString()} dmg (${dmgRatio.toFixed(2)}× own HP)`,
      detail: isLt
        ? `Padarei ${teamDamageShare.toFixed(1)}% visos komandos žalos${vsAvg} ir sunaikinai ${st.kills} priešų tankus.`
        : `Accounted for ${teamDamageShare.toFixed(1)}% of total team damage${vsAvg} alongside ${st.kills} kills.`,
    });
  }

  if (clutchLowHpSeconds >= 180 && st.survived) {
    strengths.push({
      title: isLt
        ? `Šaltakraujiškas išgyvenimas ant mažų HP (${fmtTime(clutchLowHpSeconds)}+)`
        : `Clutch low-HP survival (${fmtTime(clutchLowHpSeconds)}+ on critical HP)`,
      detail: isLt
        ? `Net nukritęs iki kritinių ${st.finalHp ?? 45} HP, neiškritai iš mūšio, išgyvenai virš ${Math.round(clutchLowHpSeconds / 60)} min. ir toliau darei milžinišką įtaką iki pat pergalės!`
        : `After dropping to ${st.finalHp ?? 45} HP, you stayed alive for over ${Math.round(clutchLowHpSeconds / 60)} minutes and kept dealing decisive late-game damage!`,
    });
  }

  if (st.shots >= 8 && hitRate >= 0.9) {
    strengths.push({
      title: isLt
        ? ` Chirurginis taiklumas: ${st.directHits}/${st.shots} (${Math.round(hitRate * 100)}%)`
        : `Surgical shot placement: ${st.directHits}/${st.shots} (${Math.round(hitRate * 100)}%)`,
      detail: isLt
        ? `Beveik nė vieno iššvaistyto šūvio pro šalį — puiki ugnies kontrolė ir kantrus suvedimas.`
        : `Virtually zero wasted shells into dirt — disciplined aiming and trigger patience.`,
    });
  }

  if (comebackWin) {
    strengths.push({
      title: isLt
        ? `Ištraukta „Comeback“ pergalė iš ${teamPeakDeficit.minDiff.toLocaleString()} HP deficito`
        : `Clutch comeback victory from ${teamPeakDeficit.minDiff.toLocaleString()} HP deficit`,
      detail: isLt
        ? `Nepaisant sunkios komandos pradžios, tavo vėlyvojo mūšio sprendimai persvėrė rezultatą į pergalę.`
        : `Despite a severe mid-game team deficit, your late-game execution turned a losing battle into a win.`,
    });
  }

  if (assistTotal >= maxHp * 0.8) {
    strengths.push({
      title: isLt
        ? `Puikus žemėlapio matomumas: ${assistTotal.toLocaleString()} asistavimo`
        : `Strong vision control: ${assistTotal.toLocaleString()} assistance`,
      detail: isLt
        ? `Suteikei komandai ${st.damageAssistedRadio.toLocaleString()} žvalgybos ir ${st.damageAssistedTrack.toLocaleString()} vikšrų asistavimo žalos.`
        : `Enabled ${st.damageAssistedRadio.toLocaleString()} spotting and ${st.damageAssistedTrack.toLocaleString()} tracking damage for allies.`,
    });
  }

  if (strengths.length === 0) {
    strengths.push({
      title: isLt
        ? `Aktyvus dalyvavimas mūšyje (${Math.round(st.mileage || 0)} m, ${st.directHits} pataik.)`
        : `Active engagement (${Math.round(st.mileage || 0)}m traveled, ${st.directHits} hits)`,
      detail: isLt
        ? `Bendra nauda komandai (žala + asistavimas + blokas): ${(combinedDmg + st.damageBlockedByArmor).toLocaleString()}.`
        : `Total combined battle contribution (damage + assist + blocked): ${(combinedDmg + st.damageBlockedByArmor).toLocaleString()}.`,
    });
  }

  return {
    player,
    overallScore,
    grade: gradeInfo.grade,
    gradeColor: gradeInfo.color,
    verdict: gradeInfo.verdict,
    subScores: [
      {
        id: 'firepower',
        label: isLt ? 'Ugnies galia' : 'Firepower',
        score: Math.round(firepowerScore * 10) / 10,
      },
      {
        id: 'survival',
        label: isLt ? 'Šarvai & Išgyvenimas' : 'Armor & Survival',
        score: Math.round(survivalScore * 10) / 10,
      },
      {
        id: 'gunnery',
        label: isLt ? 'Šaudymo disciplina' : 'Gunnery',
        score: Math.round(gunneryScore * 10) / 10,
      },
      {
        id: 'assist',
        label: isLt ? 'Žvalgyba & Asist.' : 'Recon & Assist',
        score: Math.round(assistScore * 10) / 10,
      },
      {
        id: 'impact',
        label: isLt ? 'Mūšio įtaka' : 'Match Impact',
        score: Math.round(impactScore * 10) / 10,
      },
    ],
    minuses,
    externalFactors,
    strengths,
    metrics: {
      teamDamageShare: Math.round(teamDamageShare * 10) / 10,
      artyDmg,
      artyStunSec,
      invisDmg,
      peakDeficit: teamPeakDeficit.minDiff,
    },
  };
}

function getGradeVerdict(score, isLt) {
  if (score >= 9.0) {
    return {
      grade: 'S',
      color: '#facc15',
      verdict: isLt ? 'Legendinis „Carry“ pasirodymas' : 'Legendary Carry Performance',
    };
  }
  if (score >= 7.8) {
    return {
      grade: 'A',
      color: '#4ade80',
      verdict: isLt ? 'Puikus, pergalingas indėlis' : 'Excellent High-Impact Battle',
    };
  }
  if (score >= 6.3) {
    return {
      grade: 'B',
      color: '#38bdf8',
      verdict: isLt ? 'Solidus, tvarkingas mūšis' : 'Solid Tactical Contribution',
    };
  }
  if (score >= 4.6) {
    return {
      grade: 'C',
      color: '#fb923c',
      verdict: isLt ? 'Vidutinis mūšis — buvo neišnaudotų progų' : 'Average Match — Room to Optimize',
    };
  }
  return {
    grade: 'D',
    color: '#f87171',
    verdict: isLt ? 'Sunkus mūšis — verta peržiūrėti poziciją' : 'Tough Match — Review Early Positioning',
  };
}

function findSteepestHpDrop(player, bounds) {
  const evs = player.hpEvents;
  if (!evs || evs.length < 2) return null;

  let best = null;
  for (let i = 0; i < evs.length - 1; i++) {
    let j = i + 1;
    while (j + 1 < evs.length && evs[j + 1].t - evs[i].t <= 105) {
      j++;
    }
    const lostHp = evs[i].hp - evs[j].hp;
    if (!best || lostHp > best.lostHp) {
      const p = posAtTime(player, evs[j].t);
      const grid = p ? worldToGridCell(p.x, p.z, bounds) : '—';
      best = {
        startT: evs[i + 1].t,
        endT: evs[j].t,
        lostHp,
        lostFrac: lostHp / Math.max(1, player.maxHp),
        endHp: evs[j].hp,
        grid,
      };
    }
  }
  return best;
}

function findPeakTeamDeficit(timeline) {
  if (!timeline || timeline.length === 0) {
    return { minDiff: 0, t: 0, allyAlive: 15, enemyAlive: 15 };
  }
  let worst = timeline[0];
  for (const pt of timeline) {
    if (pt.hpDiff < worst.hpDiff) worst = pt;
  }
  return {
    minDiff: worst.hpDiff,
    t: worst.t,
    allyAlive: worst.allyAlive,
    enemyAlive: worst.enemyAlive,
  };
}

function findIsolatedDamageEvent(player, allies, bounds) {
  const evs = player.hpEvents;
  if (!evs || evs.length < 2) return null;

  for (let i = 1; i < evs.length; i++) {
    const drop = evs[i - 1].hp - evs[i].hp;
    if (drop < 350) continue;
    const t = evs[i].t;
    const myPos = posAtTime(player, t);
    if (!myPos) continue;

    let nearest = Infinity;
    for (const ally of allies) {
      if (ally.id === player.id || ally.vehicleClass === 'SPG') continue;
      if (ally.deathTime !== null && ally.deathTime <= t) continue;
      const aPos = posAtTime(ally, t);
      if (!aPos) continue;
      const d = Math.hypot(aPos.x - myPos.x, aPos.z - myPos.z);
      if (d < nearest) nearest = d;
    }

    if (nearest >= 185 && nearest < 2000) {
      return {
        t,
        drop,
        nearestAllyDist: Math.round(nearest),
        grid: worldToGridCell(myPos.x, myPos.z, bounds),
      };
    }
  }
  return null;
}

function findMultiEnemyFocusWindow(playerId, shots, vehiclesById) {
  const incoming = (shots || []).filter((s) => s.targetId === playerId && s.damage > 0);
  if (incoming.length < 3) return null;

  let best = null;
  for (let i = 0; i < incoming.length; i++) {
    const t0 = incoming[i].t;
    const attackers = new Set();
    for (let j = i; j < incoming.length && incoming[j].t - t0 <= 35; j++) {
      if (incoming[j].attackerId) attackers.add(incoming[j].attackerId);
    }
    if (!best || attackers.size > best.count) {
      best = {
        t: t0,
        count: attackers.size,
        attackerNames: Array.from(attackers)
          .map((id) => vehiclesById.get(id)?.tankName || `#${id}`)
          .slice(0, 4),
      };
    }
  }
  return best;
}

/**
 * Detects the LLM provider from the API key prefix.
 * Order matters: more specific `sk-` prefixes must be checked before plain `sk-`.
 */
export function detectAiProvider(apiKey) {
  const k = String(apiKey || '').trim();
  if (/^sk-ant-/.test(k)) return 'anthropic';
  if (/^AIza/.test(k)) return 'gemini';
  if (/^sk-or-/.test(k)) return 'openrouter';
  if (/^gsk_/.test(k)) return 'groq';
  if (/^xai-/.test(k)) return 'xai';
  if (/^sk-/.test(k)) return 'openai'; // also DeepSeek (same prefix) – tried as fallback
  return null;
}

const PROVIDER_LABELS = {
  anthropic: 'Claude (Anthropic)',
  gemini: 'Gemini (Google)',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
  groq: 'Groq',
  xai: 'xAI Grok',
};

/** OpenAI-compatible chat endpoints and model candidates (first one that exists wins). */
const OPENAI_COMPATIBLE = {
  openai: { base: 'https://api.openai.com/v1', models: ['gpt-5-mini', 'gpt-4.1-mini', 'gpt-4o-mini'] },
  deepseek: { base: 'https://api.deepseek.com/v1', models: ['deepseek-chat'] },
  openrouter: { base: 'https://openrouter.ai/api/v1', models: ['openrouter/auto'] },
  groq: { base: 'https://api.groq.com/openai/v1', models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'] },
  xai: { base: 'https://api.x.ai/v1', models: ['grok-3-mini', 'grok-beta'] },
};

class ProviderHttpError extends Error {
  constructor(provider, status, body) {
    super(`${PROVIDER_LABELS[provider] || provider} API HTTP ${status}: ${String(body).slice(0, 180)}`);
    this.status = status;
    this.body = String(body);
  }
}

/** True when the error means "this model name does not exist / is not available" → try next candidate. */
function isModelUnavailable(err) {
  if (!(err instanceof ProviderHttpError)) return false;
  if (err.status === 404) return true;
  return err.status === 400 && /model/i.test(err.body) && /(not.?found|does not exist|invalid|unknown|decommission|unsupported)/i.test(err.body);
}

async function callGemini(apiKey, prompt) {
  const candidates = ['gemini-2.5-flash', 'gemini-flash-latest'];
  let lastErr = null;
  for (const model of candidates) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.45, maxOutputTokens: 900 },
      }),
    });
    if (!resp.ok) {
      lastErr = new ProviderHttpError('gemini', resp.status, await resp.text().catch(() => ''));
      if (isModelUnavailable(lastErr)) continue;
      throw lastErr;
    }
    const data = await resp.json();
    const text =
      data?.candidates?.[0]?.content?.parts?.map((pt) => pt.text || '').join('\n').trim() || '';
    if (!text) throw new Error('Empty response from Gemini API.');
    return { text, model };
  }
  throw lastErr;
}

async function callAnthropic(apiKey, prompt) {
  const model = 'claude-opus-5-5';
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      // Required for calling the API directly from a browser page (key stays in the user's browser)
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model,
      max_tokens: 16000,
      fallbacks: 'default',
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!resp.ok) {
    throw new ProviderHttpError('anthropic', resp.status, await resp.text().catch(() => ''));
  }
  const data = await resp.json();
  if (data?.stop_reason === 'refusal') {
    throw new Error('Claude declined this request (stop_reason: refusal).');
  }
  const text = (data?.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!text) throw new Error('Empty response from Claude API.');
  return { text, model: data.model || model };
}

async function callOpenAICompatible(provider, apiKey, prompt) {
  const cfg = OPENAI_COMPATIBLE[provider];
  let lastErr = null;
  for (const model of cfg.models) {
    const resp = await fetch(`${cfg.base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!resp.ok) {
      lastErr = new ProviderHttpError(provider, resp.status, await resp.text().catch(() => ''));
      if (isModelUnavailable(lastErr)) continue;
      throw lastErr;
    }
    const data = await resp.json();
    const text = String(data?.choices?.[0]?.message?.content || '').trim();
    if (!text) throw new Error(`Empty response from ${PROVIDER_LABELS[provider]} API.`);
    return { text, model: data.model || model };
  }
  throw lastErr;
}

/**
 * Optional LLM Deep Coach: sends structured match telemetry directly from the
 * user's browser to whichever provider their API key belongs to (Gemini, Claude,
 * OpenAI, DeepSeek, OpenRouter, Groq, xAI). The key never leaves the browser
 * except in the request to that provider.
 */
export async function requestGeminiDeepCoach(battle, report, apiKey, lang = 'lt') {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) {
    throw new Error(
      lang === 'lt'
        ? 'Įveskite savo AI API raktą (Gemini, Claude, OpenAI, DeepSeek, OpenRouter, Groq ar xAI).'
        : 'Please enter your AI API key (Gemini, Claude, OpenAI, DeepSeek, OpenRouter, Groq or xAI).'
    );
  }
  const provider = detectAiProvider(cleanKey);
  if (!provider) {
    throw new Error(
      lang === 'lt'
        ? 'Neatpažintas API raktas. Palaikomi: Gemini (AIza…), Claude (sk-ant-…), OpenAI / DeepSeek (sk-…), OpenRouter (sk-or-…), Groq (gsk_…), xAI (xai-…).'
        : 'Unrecognised API key. Supported: Gemini (AIza…), Claude (sk-ant-…), OpenAI / DeepSeek (sk-…), OpenRouter (sk-or-…), Groq (gsk_…), xAI (xai-…).'
    );
  }

  const p = report.player;
  const st = p.stats;
  const payloadSummary = {
    map: battle.meta.mapDisplayName,
    mode: battle.meta.gameplayId,
    result: battle.meta.result,
    durationSec: battle.meta.duration,
    tank: p.tankName,
    class: p.vehicleClass,
    maxHp: p.maxHp,
    finalHp: st.finalHp,
    survived: st.survived,
    damageDealt: st.damageDealt,
    assistRadio: st.damageAssistedRadio,
    assistTrack: st.damageAssistedTrack,
    blockedByArmor: st.damageBlockedByArmor,
    kills: st.kills,
    shots: st.shots,
    directHits: st.directHits,
    piercings: st.piercings,
    teamDamageSharePct: report.metrics.teamDamageShare,
    artyDamageTaken: report.metrics.artyDmg,
    artyStunSec: report.metrics.artyStunSec,
    invisibleDamageTaken: report.metrics.invisDmg,
    worstTeamHpDeficit: report.metrics.peakDeficit,
    telemetryScore: report.overallScore,
    detectedMinuses: report.minuses.map((m) => m.title),
    detectedExternalFactors: report.externalFactors.map((e) => e.title),
  };

  const prompt =
    lang === 'lt'
      ? `Tu esi profesionalus World of Tanks e-sporto treneris. Išanalizuok šio mūšio telemetriją ir parašyk glaustą, konkretų, draugišką įvertinimą lietuvių kalba (be bendrinių frazių, remkis tikrais skaičiais ir tanku):
1) Trumpas verdiktas ir ką reiškia ${report.overallScore}/10 rezultatas su ${p.tankName} žemėlapyje ${battle.meta.mapDisplayName}.
2) 2–3 konkretūs patarimai, ką žaidėjas galėjo padaryti geriau (šarvų kampavimas, HP saugojimas, nepramušti šūviai ar asistavimas).
3) Kas tikrai nepriklausė nuo žaidėjo (artilerija, komandos HP deficitas, neaptikti priešai, sąjungininkų žlugimas) — objektyviai atskirk jo atsakomybę nuo komandos/RNG.

Mūšio duomenys JSON:
${JSON.stringify(payloadSummary)}`
      : `You are a professional World of Tanks esports coach. Analyze this battle telemetry and write a sharp, concrete, encouraging breakdown in English referencing the exact tank, map, and numbers:
1) Brief verdict explaining the ${report.overallScore}/10 score in ${p.tankName} on ${battle.meta.mapDisplayName}.
2) 2–3 actionable improvements under the player's control (HP trading, armor angling, shot penetration, or assistance).
3) What was genuinely outside the player's control (artillery focus/stun, team flank collapse/HP deficit, unspotted snipers) — fairly separating personal responsibility from team/RNG factors.

Battle telemetry JSON:
${JSON.stringify(payloadSummary)}`;

  let result;
  let usedProvider = provider;
  if (provider === 'gemini') {
    result = await callGemini(cleanKey, prompt);
  } else if (provider === 'anthropic') {
    result = await callAnthropic(cleanKey, prompt);
  } else if (provider === 'openai') {
    // OpenAI and DeepSeek keys share the `sk-` prefix: if OpenAI rejects the key, try DeepSeek.
    // OpenAI's 401 responses carry no CORS header, so in a browser a bad key shows up as a
    // network TypeError ("Failed to fetch") rather than an HTTP 401.
    try {
      result = await callOpenAICompatible('openai', cleanKey, prompt);
    } catch (err) {
      const keyRejected =
        err instanceof TypeError || (err instanceof ProviderHttpError && err.status === 401);
      if (!keyRejected) throw err;
      try {
        result = await callOpenAICompatible('deepseek', cleanKey, prompt);
        usedProvider = 'deepseek';
      } catch (dsErr) {
        if (dsErr instanceof ProviderHttpError && dsErr.status === 401) {
          throw new Error(
            lang === 'lt'
              ? 'Raktą atmetė ir OpenAI, ir DeepSeek. Patikrinkite, ar raktas teisingas ir aktyvus.'
              : 'The key was rejected by both OpenAI and DeepSeek. Check that it is correct and active.'
          );
        }
        throw dsErr;
      }
    }
  } else {
    result = await callOpenAICompatible(provider, cleanKey, prompt);
  }

  return `[${PROVIDER_LABELS[usedProvider]} · ${result.model}]\n\n${result.text}`;
}
