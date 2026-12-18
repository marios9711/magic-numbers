// Telegram messages for the daily slip: new picks as soon as they are logged, and results once
// they are graded. Needs the GitHub secrets TG_TOKEN (bot token from @BotFather) and TG_CHAT
// (chat id); without them it does nothing. Remembers what was sent in data/sm/notified.json.
const S = require('./smlib');

const TOKEN = process.env.TG_TOKEN, CHAT = process.env.TG_CHAT;
const NAMES = { win: 'Win', over25: 'Over 2.5', ht15: '1st-half over 1.5' };
const esc = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
// Night games (Marios, 12 Nov): kick-off from 22:00 to 09:00 Cyprus time gets a 🌙 mark, since he can't
// follow the line-up check or late prices then. They are still sent and still count in the test.
const night = ts => { const h = Number(new Date(ts * 1000).toLocaleString('en-GB', { timeZone: 'Asia/Nicosia', hour: '2-digit', hour12: false })) % 24; return h >= 22 || h < 9; };
const time = ts => new Date(ts * 1000).toLocaleString('en-GB', { timeZone: 'Europe/Bucharest', weekday: 'short', hour: '2-digit', minute: '2-digit' });

async function send(text, replyTo) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true,
      ...(replyTo ? { reply_to_message_id: replyTo, allow_sending_without_reply: true } : {}) }),
  });
  if (!r.ok) throw new Error(`Telegram ${r.status}`);
  const j = await r.json().catch(() => ({}));
  return j.result && j.result.message_id;
}

(async () => {
  if (!TOKEN || !CHAT) { console.log('notify.js: TG_TOKEN / TG_CHAT not set — skipping.'); return; }
  const picks = S.readJSON(S.p('picks.json'), { picks: [] }).picks;
  const done = S.readJSON(S.p('notified.json'), { picks: [], results: [] });
  const sentP = new Set(done.picks), sentR = new Set(done.results), sentS = new Set(done.skips || []);
  // Telegram message id of the slip message each pick was in (the live logger replies to it with
  // the line-up check). Published with the site so the logger can read it.
  const msgFile = S.p('../../docs/data/sm/tgmsg.json'), msgIds = S.readJSON(msgFile, {});

  const fresh = picks.filter(p => !sentP.has(p.id) && p.ts > S.now()).sort((a, b) => a.ts - b.ts);
  if (fresh.length) {
    // Grouped by match day (Marios, 13 Nov: a slip sent today can hold tomorrow's games), in kick-off order.
    const dayOf = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { timeZone: 'Europe/Bucharest', weekday: 'short', day: 'numeric', month: 'short' });
    const hm = ts => new Date(ts * 1000).toLocaleTimeString('en-GB', { timeZone: 'Europe/Bucharest', hour: '2-digit', minute: '2-digit' });
    const lines = [`🧾 <b>Slip</b> · ${fresh.length} new pick${fresh.length > 1 ? 's' : ''}`];
    let lastDay = null;
    for (const p of fresh) {
      const d = dayOf(p.ts);
      if (d !== lastDay) { lines.push(`\n📅 <b>${esc(d)}</b>`); lastDay = d; }
      // Short format (Marios's choice): match, pick and price only. Details stay on the site.
      // Price line (Marios, 13 Nov: he bets at bet365 and the OPAP shop): the minimum price worth taking,
      // and bet365's price with ✓ when it is enough. Older picks without minOdds show the best price.
      // (Marios, 14 Nov: just the minimum, no bet365 part; bet365's price stays on the site)
      const price = p.minOdds ? `bet at min <b>${p.minOdds.toFixed(2)}</b>` : `@ <b>${p.odds.toFixed(2)}</b>`;
      lines.push(`${night(p.ts) ? '🌙' : '•'} ${hm(p.ts)} ${esc(p.hn)} – ${esc(p.an)}\n   ${esc(S.label(p.key, p.hn, p.an))} · ${price}`
        + (p.warn ? `\n   ⚠️ ${esc(p.warn)}` : ''));
    }
    const mid = await send(lines.join('\n'));
    for (const p of fresh) { sentP.add(p.id); if (mid) msgIds[p.id] = mid; }
  }

  // Skip warning (Marios, 16 Nov, after Crotone): if, before kick-off, the sharp market's chance for a
  // pick has dropped by SKIP_DROP or more since it was picked, a "❌ skip" reply goes to the slip message.
  // On the first 21 picks, those that later moved against won 1 of 5 (−€19).
  const SKIP_DROP = 0.03;
  for (const p of picks) {
    if (sentS.has(p.id) || !sentP.has(p.id) || p.ts <= S.now() || p.fairL == null || p.fair0 == null) continue;
    if (p.fairL - p.fair0 > -SKIP_DROP) continue;
    const pc = x => `${Math.round(x * 100)}%`;
    await send(`❌ <b>Skip</b> · ${esc(p.hn)} – ${esc(p.an)}\n${esc(S.label(p.key, p.hn, p.an))}: the market moved against it `
      + `(chance ${pc(p.fair0)} → ${pc(p.fairL)}${p.oddsL ? `, price now ${p.oddsL.toFixed(2)}` : ''})`, msgIds[p.id]).catch(e => console.log('skip msg failed', e.message));
    sentS.add(p.id);
  }

  // Results the live logger already sent (it grades slip picks every 2 minutes) are not repeated here.
  const live = S.readJSON(S.p('../../docs/data/sm/live.json'), {});
  for (const r of live.slipres || []) if (r.sent) sentR.add(r.pid);
  const graded = picks.filter(p => p.r != null && !sentR.has(p.id));
  if (graded.length) {
    const lines = ['📊 <b>Results</b>'];
    for (const p of graded.slice(0, 25)) {
      const sc = p.grp === 'ht15' ? (String(p.score).match(/HT \d+-\d+/) || [p.score])[0] : String(p.score).split(' (')[0];
      lines.push(`${p.r > 0 ? '✅' : p.r < 0 ? '❌' : '➖'} ${esc(p.hn)} – ${esc(p.an)}: ${esc(S.label(p.key, p.hn, p.an))} (${esc(sc)})`);
    }
    await send(lines.join('\n'));
    for (const p of graded) sentR.add(p.id);
  }

  // Pinnacle picks (scripts/sm/pinpicks.js, from 2 Dec 2026): own message, own results, same skip rule.
  // Under 2.5 picks stay paper only (Marios, 18 Dec 2026: Unders won 8 of 22, −€54, the whole loss of
  // this list). They are still logged and graded on the site, just not sent here.
  const PIN_TG_SKIP = new Set(['U2.5']);
  const pins = S.readJSON(S.p('pinpicks.json'), { picks: [] }).picks.filter(p => !PIN_TG_SKIP.has(p.key));
  const pid = p => `pin:${p.id}`;
  const freshPin = pins.filter(p => !sentP.has(pid(p)) && p.ts > S.now()).sort((a, b) => a.ts - b.ts);
  if (freshPin.length) {
    const hm = ts => new Date(ts * 1000).toLocaleString('en-GB', { timeZone: 'Europe/Bucharest', weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const lines = [`📌 <b>Pinnacle picks</b> · ${freshPin.length} new`];
    for (const p of freshPin) {
      lines.push(`${night(p.ts) ? '🌙' : '•'} ${hm(p.ts)} ${esc(p.hn)} – ${esc(p.an)}\n   ${esc(S.label(p.key, p.hn, p.an))} · bet365 <b>${p.odds.toFixed(2)}</b> (min ${p.minOdds.toFixed(2)})`);
    }
    const mid = await send(lines.join('\n'));
    for (const p of freshPin) { sentP.add(pid(p)); if (mid) msgIds[pid(p)] = mid; }
  }
  for (const p of pins) {
    const k = pid(p);
    if (sentS.has(k) || !sentP.has(k) || p.ts <= S.now() || p.fairL == null || p.fair0 == null) continue;
    if (p.fairL - p.fair0 > -SKIP_DROP) continue;
    const pc = x => `${Math.round(x * 100)}%`;
    await send(`❌ <b>Skip</b> · ${esc(p.hn)} – ${esc(p.an)}\n${esc(S.label(p.key, p.hn, p.an))}: Pinnacle moved against it `
      + `(chance ${pc(p.fair0)} → ${pc(p.fairL)})`, msgIds[k]).catch(e => console.log('skip msg failed', e.message));
    sentS.add(k);
  }
  const gradedPin = pins.filter(p => p.r != null && !sentR.has(pid(p)) && sentP.has(pid(p)));
  if (gradedPin.length) {
    const lines = ['📊 <b>Pinnacle picks — results</b>'];
    for (const p of gradedPin.slice(0, 25)) lines.push(`${p.r > 0 ? '✅' : p.r < 0 ? '❌' : '➖'} ${esc(p.hn)} – ${esc(p.an)}: ${esc(S.label(p.key, p.hn, p.an))} @ ${p.odds.toFixed(2)} (${esc(p.score)})`);
    await send(lines.join('\n'));
    for (const p of gradedPin) sentR.add(pid(p));
  }

  // Cards picks from Stats value (Marios, 18 Dec 2026): cards had won 28 of 42 (+24%) and beat the later
  // price two times in three. Corners stay paper only (+2%, beat the later price only 38% of the time).
  const svLabel = p => `${p.side === 'O' ? 'Over' : 'Under'} ${p.key.slice(1)} cards`;
  const cards = S.readJSON(S.p('statsval.json'), { picks: [] }).picks.filter(p => p.key && p.key[0] === 'K');
  const cid = p => `sv:${p.id}`;
  const freshCards = cards.filter(p => !sentP.has(cid(p)) && p.ts > S.now()).sort((a, b) => a.ts - b.ts);
  if (freshCards.length) {
    const hm = ts => new Date(ts * 1000).toLocaleString('en-GB', { timeZone: 'Europe/Bucharest', weekday: 'short', hour: '2-digit', minute: '2-digit' });
    const lines = [`🟨 <b>Cards picks</b> · ${freshCards.length} new`];
    for (const p of freshCards) {
      const b365 = p.b365 && !/bet365/i.test(p.book || '') ? ` · bet365 ${p.b365.toFixed(2)}` : '';
      lines.push(`${night(p.ts) ? '🌙' : '•'} ${hm(p.ts)} ${esc(p.hn)} – ${esc(p.an)}\n   ${esc(svLabel(p))} · best <b>${p.odds.toFixed(2)}</b> (${esc(p.book)})${b365}`
        + (p.referee ? `\n   ref ${esc(p.referee)}` : ''));
    }
    const mid = await send(lines.join('\n'));
    for (const p of freshCards) { sentP.add(cid(p)); if (mid) msgIds[cid(p)] = mid; }
  }
  const gradedCards = cards.filter(p => p.r != null && !sentR.has(cid(p)) && sentP.has(cid(p)));
  if (gradedCards.length) {
    const lines = ['📊 <b>Cards picks — results</b>'];
    for (const p of gradedCards.slice(0, 25)) lines.push(`${p.void ? '➖' : p.r > 0 ? '✅' : '❌'} ${esc(p.hn)} – ${esc(p.an)}: ${esc(svLabel(p))} @ ${p.odds.toFixed(2)}${p.total != null ? ` (${p.total} cards)` : p.void ? ' (void)' : ''}`);
    await send(lines.join('\n'));
    for (const p of gradedCards) sentR.add(cid(p));
  }

  S.writeJSON(msgFile, Object.fromEntries(Object.entries(msgIds).slice(-500)));
  S.writeJSON(S.p('notified.json'), { picks: [...sentP].slice(-3000), results: [...sentR].slice(-3000), skips: [...sentS].slice(-3000) });
  console.log('notify.js', JSON.stringify({ newPicks: fresh.length, results: graded.length, pinPicks: freshPin.length, pinResults: gradedPin.length, cardPicks: freshCards.length, cardResults: gradedCards.length }));
})().catch(e => { console.error('notify.js failed:', e.message); process.exitCode = 1; });
