// MrTopup Shop Bot — Cloudflare Worker
// প্রোডাক্ট (ফ্রি ফায়ার ডায়মন্ড ইত্যাদি) বিক্রি + AI সহায়তা
//
// Secrets:   TELEGRAM_BOT_TOKEN, WEBHOOK_SECRET, GEMINI_API_KEY
// Variables: OWNER_ID (মালিকের টেলিগ্রাম ID)
//            GEMINI_MODEL (ঐচ্ছিক, ডিফল্ট gemini-flash-latest), AI_DAILY_LIMIT (ঐচ্ছিক, ডিফল্ট 20)
// KV binding: DB

const MENU = {
  inline_keyboard: [
    [{ text: "💎 প্রোডাক্ট দেখুন", callback_data: "shop" }],
    [
      { text: "🤖 AI সহায়তা", callback_data: "ai" },
      { text: "📦 আমার অর্ডার", callback_data: "my" },
    ],
  ],
};
// কমান্ড তালিকা বদলালে এই সংখ্যা বাড়াতে হবে
const MENU_VER = "2";
const BACK = { inline_keyboard: [[{ text: "🏠 মেনু", callback_data: "menu" }]] };
const WELCOME = "👋 আসসালামু আলাইকুম! MrTopup-এ স্বাগতম।\n\nনিচের মেনু থেকে বেছে নিন:";

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runPromo(env));
  },

  async fetch(request, env) {
    if (request.method !== "POST") return new Response("Shop bot is running");
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }
    const update = await request.json();
    try {
      if (update.callback_query) await onCallback(update.callback_query, env);
      else {
        const m = update.message || update.edited_message;
        if (m && ["group", "supergroup"].includes(m.chat.type)) await onGroup(m, env, !!update.edited_message);
        else if (update.message) await onMessage(update.message, env);
      }
    } catch (e) {
      const id = update.message?.chat.id || update.callback_query?.message?.chat.id;
      const chat = (update.message || update.edited_message || update.callback_query?.message)?.chat;
      if (id && chat?.type === "private") await send(env, id, "⚠️ একটু সমস্যা হয়েছে, আবার চেষ্টা করুন।", BACK);
      if (env.OWNER_ID) await send(env, env.OWNER_ID, "⚠️ বটে এরর: " + e.message);
    }
    return new Response("ok");
  },
};

// ---------- সাধারণ সাহায্যকারী ----------

const tg = (env, method, body) =>
  fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const send = (env, chatId, text, markup) =>
  tg(env, "sendMessage", { chat_id: chatId, text, ...(markup ? { reply_markup: markup } : {}) });
const edit = (env, cb, text, markup) =>
  tg(env, "editMessageText", {
    chat_id: cb.message.chat.id,
    message_id: cb.message.message_id,
    text,
    ...(markup ? { reply_markup: markup } : {}),
  });

const isOwner = (env, uid) => !!env.OWNER_ID && String(uid) === String(env.OWNER_ID);
const getJ = async (env, k, d) => JSON.parse((await env.DB.get(k)) || "null") ?? d;
const putJ = (env, k, v, ttl) => env.DB.put(k, JSON.stringify(v), ttl ? { expirationTtl: ttl } : undefined);
const toEn = (s) => String(s).replace(/[০-৯]/g, (d) => "০১২৩৪৫৬৭৮৯".indexOf(d));
const today = () => new Date().toISOString().slice(0, 10);

const getProducts = (env) => getJ(env, "products", []);
const getState = (env, uid) => getJ(env, "st:" + uid, null);
const setState = (env, uid, s) => putJ(env, "st:" + uid, s, 3600);
const clearState = (env, uid) => env.DB.delete("st:" + uid);

// ---------- মেসেজ ----------

async function onMessage(msg, env) {
  const chatId = msg.chat.id;
  const uid = msg.from.id;
  const text = (msg.text || "").trim();
  const say = (t, m) => send(env, chatId, t, m);

  // অন্য বটের মেসেজ: শুধু নিজের APK বটেরটা মালিককে জানানো, কখনো উত্তর নয় (না হলে দুই বট অনন্ত লুপে পড়বে)
  if (msg.from.is_bot) {
    const apk = (env.APK_BOT || "mrtopup_help_bot").toLowerCase();
    if ((msg.from.username || "").toLowerCase() === apk && env.OWNER_ID) await send(env, env.OWNER_ID, "📲 APK বট: " + text.slice(0, 500));
    return;
  }

  // কমান্ড মেনু সাজানো (মালিক /start বা /help দিলে)
  // মেনু একবার বসালেই থাকে, তাই প্রতিবার পাঠানো হয় না
  if (/^\/(start|help)/.test(text) && isOwner(env, uid) && (await env.DB.get("menuver")) !== MENU_VER) {
    await setMenus(env);
    await env.DB.put("menuver", MENU_VER);
  }

  // মালিকের কমান্ড
  if (text.startsWith("/") && isOwner(env, uid) && (await ownerCommand(env, text, say))) return;

  if (text.startsWith("/start")) {
    await clearState(env, uid);
    return say(WELCOME, MENU);
  }
  if (text.startsWith("/cancel")) {
    await clearState(env, uid);
    return say("❌ বাতিল করা হয়েছে।", MENU);
  }
  if (text.startsWith("/id")) return say("🆔 আপনার টেলিগ্রাম ID: " + uid);

  // অচেনা কমান্ড AI-তে যাবে না
  if (text.startsWith("/")) return say("এই কমান্ডটা চিনতে পারলাম না।", MENU);

  if (!text) return say("দয়া করে লিখে জানান, বা মেনু ব্যবহার করুন।", MENU);

  const st = await getState(env, uid);

  // অর্ডার: Free Fire UID
  if (st && st.step === "ffuid") {
    const v = toEn(text).replace(/\s/g, "");
    if (!/^\d{5,15}$/.test(v)) return say("⚠️ Player ID শুধু সংখ্যা হবে (৫-১৫ অঙ্ক)। আবার লিখুন:");
    st.ffuid = v;
    st.step = "method";
    await setState(env, uid, st);
    return say(`✅ Player ID: ${v}\n\nকীভাবে পেমেন্ট করবেন?`, {
      inline_keyboard: [
        [{ text: "bKash", callback_data: "m:bkash" }, { text: "Nagad", callback_data: "m:nagad" }],
        [{ text: "❌ বাতিল", callback_data: "menu" }],
      ],
    });
  }

  // অর্ডার: TrxID
  if (st && st.step === "trx") {
    const trx = text.replace(/\s/g, "").toUpperCase();
    if (!/^[A-Z0-9]{6,20}$/.test(trx)) return say("⚠️ TrxID ঠিক মনে হচ্ছে না (৬-২০ অক্ষর, ইংরেজি অক্ষর/সংখ্যা)। আবার লিখুন:");
    if (await env.DB.get("trx:" + trx)) return say("⚠️ এই TrxID আগেই ব্যবহার হয়েছে। সঠিক TrxID দিন, না হলে মালিকের সাথে যোগাযোগ করুন।");
    return createOrder(env, msg.from, chatId, st, trx);
  }

  // বাকি সবকিছুতে AI
  await setState(env, uid, { step: "ai" });
  await tg(env, "sendChatAction", { chat_id: chatId, action: "typing" });
  const reply = await askAI(env, uid, text);
  return say(reply, MENU);
}

// ---------- গ্রুপ সামলানো ----------

const WARN_LIMIT = 3;
const GROUP_HELP =
  "👮 অ্যাডমিন কমান্ড (কারো মেসেজে রিপ্লাই দিয়ে লিখুন):\n" +
  "/warn — সতর্ক করা (৩ বার হলে ২৪ ঘণ্টা মিউট)\n/mute — ২৪ ঘণ্টা মিউট\n/unmute — মিউট তোলা\n" +
  "/ban — বের করে দেওয়া\n/unban — ব্যান তোলা\n\n" +
  "/badword শব্দ — শব্দ নিষিদ্ধ করা\n/unbadword শব্দ — নিষেধ তোলা";

async function isAdmin(env, msg) {
  if (msg.sender_chat?.id === msg.chat.id || isOwner(env, msg.from?.id)) return true;
  const j = await (await tg(env, "getChatMember", { chat_id: msg.chat.id, user_id: msg.from.id })).json();
  // যাচাই করা না গেলে কারো মেসেজ মোছা হবে না
  return !j.ok || ["creator", "administrator"].includes(j.result.status);
}

const mute = (env, chatId, userId) =>
  tg(env, "restrictChatMember", {
    chat_id: chatId, user_id: userId,
    permissions: { can_send_messages: false },
    until_date: Math.floor(Date.now() / 1000) + 86400,
  });

async function warn(env, chatId, user, reason) {
  const k = `w:${chatId}:${user.id}`;
  const n = parseInt((await env.DB.get(k)) || "0", 10) + 1;
  if (n >= WARN_LIMIT) {
    await env.DB.delete(k);
    const j = await (await mute(env, chatId, user.id)).json();
    return send(env, chatId, j.ok ? `🔇 ${user.first_name} ২৪ ঘণ্টার জন্য মিউট। (${reason})` : `⚠️ ${user.first_name}-কে মিউট করা গেল না। বটের অ্যাডমিন পারমিশন দেখুন।`);
  }
  await env.DB.put(k, String(n), { expirationTtl: 2592000 });
  return send(env, chatId, `⚠️ ${user.first_name}, ${reason}। সতর্কতা ${n}/${WARN_LIMIT}`);
}

async function onGroup(msg, env, edited) {
  const chatId = msg.chat.id;

  if (msg.new_chat_members) {
    const names = msg.new_chat_members.filter((u) => !u.is_bot).map((u) => u.first_name).join(", ");
    if (names) await send(env, chatId, `👋 স্বাগতম ${names}!\nগ্রুপে লিংক বা বিজ্ঞাপন দেওয়া নিষেধ।`);
    return;
  }
  // লিংক করা চ্যানেলের পোস্ট বাদ
  if (msg.is_automatic_forward || !msg.from) return;

  if (!edited && (await promoGroupCommand(env, msg))) return;

  const text = msg.text || msg.caption || "";
  const [first, ...more] = text.trim().split(/\s+/);
  const cmd = first.split("@")[0].toLowerCase();
  const word = more.join(" ").toLowerCase();
  const words = await getJ(env, "bad:" + chatId, []);
  const commands = ["/ghelp", "/warn", "/mute", "/unmute", "/ban", "/unban", "/badword", "/unbadword"];

  if (!edited && commands.includes(cmd) && (await isAdmin(env, msg))) {
    if (cmd === "/ghelp") return send(env, chatId, GROUP_HELP);
    if (cmd === "/badword" || cmd === "/unbadword") {
      if (!word) return send(env, chatId, `ব্যবহার: ${cmd} শব্দ`);
      const list = words.filter((w) => w !== word);
      if (cmd === "/badword") list.push(word);
      await putJ(env, "bad:" + chatId, list);
      return send(env, chatId, "✅ তালিকা আপডেট হয়েছে।");
    }
    const target = msg.reply_to_message?.from;
    if (!target || target.is_bot) return send(env, chatId, "যাকে করতে চান তার মেসেজে রিপ্লাই দিয়ে কমান্ডটা লিখুন।");
    if (cmd === "/warn") return warn(env, chatId, target, "গ্রুপের নিয়ম মেনে চলুন");
    const who = { chat_id: chatId, user_id: target.id };
    let res;
    if (cmd === "/mute") res = await mute(env, chatId, target.id);
    if (cmd === "/ban") res = await tg(env, "banChatMember", who);
    if (cmd === "/unban") res = await tg(env, "unbanChatMember", { ...who, only_if_banned: true });
    if (cmd === "/unmute") {
      // গ্রুপের সাধারণ পারমিশন ফিরিয়ে দেওয়া
      const chat = await (await tg(env, "getChat", { chat_id: chatId })).json();
      res = await tg(env, "restrictChatMember", { ...who, permissions: chat.result?.permissions || { can_send_messages: true } });
    }
    const j = await res.json();
    return send(env, chatId, j.ok ? `✅ ${target.first_name}: ${cmd.slice(1)} করা হয়েছে।` : "❌ হয়নি: " + j.description);
  }

  const hasLink = [...(msg.entities || []), ...(msg.caption_entities || [])].some((e) => e.type === "url" || e.type === "text_link");
  const lower = text.toLowerCase();
  const hasBad = words.some((w) => lower.includes(w));
  if (!hasLink && !hasBad) return;
  if (await isAdmin(env, msg)) return;

  const del = await (await tg(env, "deleteMessage", { chat_id: chatId, message_id: msg.message_id })).json();
  if (del.ok) await warn(env, chatId, msg.from, hasLink ? "লিংক দেওয়া নিষেধ" : "নিষিদ্ধ শব্দ ব্যবহার করবেন না");
}

// ---------- প্রচার ----------

const getPromoGroups = (env) => getJ(env, "pgroups", []);

async function promoGroupCommand(env, msg) {
  const cmd = (msg.text || "").trim().split(/\s+/)[0].split("@")[0].toLowerCase();
  if (cmd !== "/addpromo" && cmd !== "/stoppromo") return false;
  // চালু করতে পারবেন শুধু মালিক, বন্ধ করতে পারবেন মালিক বা গ্রুপের অ্যাডমিন
  const allowed = cmd === "/addpromo" ? isOwner(env, msg.from.id) : await isAdmin(env, msg);
  if (!allowed) return true;
  const list = (await getPromoGroups(env)).filter((g) => g !== msg.chat.id);
  if (cmd === "/addpromo") list.push(msg.chat.id);
  await putJ(env, "pgroups", list);
  await send(env, msg.chat.id, cmd === "/addpromo" ? "✅ এই গ্রুপে প্রচার চালু হলো। বন্ধ করতে /stoppromo" : "🛑 এই গ্রুপে প্রচার বন্ধ হলো।");
  return true;
}

async function sendPromo(env, chatId, text) {
  const me = await (await tg(env, "getMe", {})).json();
  const markup = me.result?.username
    ? { inline_keyboard: [[{ text: "🛒 অর্ডার করুন", url: `https://t.me/${me.result.username}` }]] }
    : undefined;
  return (await send(env, chatId, text, markup)).json();
}

async function runPromo(env, force) {
  const text = await env.DB.get("promo");
  if (!text) return 0;
  const hours = parseInt((await env.DB.get("promohours")) || "12", 10);
  const last = parseInt((await env.DB.get("promolast")) || "0", 10);
  // ক্রন কয়েক সেকেন্ড আগে-পরে চলতে পারে, তাই ৫ মিনিট ছাড়
  if (!force && Date.now() - last < hours * 3600000 - 300000) return 0;
  await env.DB.put("promolast", String(Date.now()));
  let sent = 0;
  const groups = await getPromoGroups(env);
  const keep = [];
  for (const g of groups) {
    const j = await sendPromo(env, g, text);
    if (j.ok) sent++;
    // বটকে বের করে দিলে বা ব্লক করলে তালিকা থেকে বাদ
    if (j.ok || j.error_code !== 403) keep.push(g);
  }
  if (keep.length !== groups.length) await putJ(env, "pgroups", keep);
  return sent;
}

// ---------- কমান্ড মেনু ----------

async function setMenus(env) {
  const list = (o) => Object.entries(o).map(([command, description]) => ({ command, description }));
  const user = { start: "মেনু খুলুন", cancel: "বাতিল করুন", id: "আমার টেলিগ্রাম আইডি" };
  const owner = {
    ...user,
    help: "মালিকের সব কমান্ড", add: "প্রোডাক্ট যোগ করুন", products: "সব প্রোডাক্ট", price: "দাম বদলান",
    del: "প্রোডাক্ট মুছুন", setpay: "পেমেন্ট নম্বর দিন", orders: "অপেক্ষমাণ অর্ডার",
    setchannel: "চ্যানেল সেট করুন", post: "চ্যানেলে পোস্ট করুন",
    setpromo: "প্রচারের লেখা দিন", promotime: "কত ঘণ্টা পরপর", promonow: "এখনই প্রচার করুন",
  };
  const group = {
    ghelp: "গ্রুপের কমান্ড", warn: "সতর্ক করুন", mute: "২৪ ঘণ্টা মিউট", unmute: "মিউট তুলুন",
    ban: "বের করে দিন", unban: "ব্যান তুলুন", badword: "শব্দ নিষিদ্ধ করুন", unbadword: "নিষেধ তুলুন",
  };
  const set = (commands, scope) => tg(env, "setMyCommands", { commands: list(commands), scope });
  await Promise.all([
    set(user, { type: "default" }),
    set(user, { type: "all_private_chats" }),
    set(owner, { type: "chat", chat_id: Number(env.OWNER_ID) }),
    set(group, { type: "all_chat_administrators" }),
  ]);
}

// ---------- মালিকের কমান্ড ----------

async function ownerCommand(env, text, say) {
  const [cmd, ...restArr] = text.split(/\s+/);
  const rest = text.slice(cmd.length).trim();

  if (cmd === "/help") {
    await say(
      "🛠 মালিকের কমান্ড:\n\n" +
      "/add নাম | দাম | বিবরণ(ঐচ্ছিক)  (| এর বদলে । ও চলবে)\n  যেমন: /add ১০০ ডায়মন্ড | 80 | ইনস্ট্যান্ট ডেলিভারি\n" +
      "/products — সব প্রোডাক্ট (ID সহ)\n" +
      "/price ID নতুনদাম — দাম বদলান\n" +
      "/del ID — প্রোডাক্ট মুছুন\n" +
      "/setpay bkash 01XXXXXXXXX — পেমেন্ট নম্বর\n" +
      "/setpay nagad 01XXXXXXXXX\n" +
      "/orders — অপেক্ষমাণ অর্ডার\n\n" +
      "📢 চ্যানেল:\n/setchannel @চ্যানেলের_নাম\n/post লেখা — চ্যানেলে পোস্ট\n\n" +
      "📣 প্রচার:\n/setpromo লেখা\n/promotime ঘণ্টা (ডিফল্ট ১২)\n/promonow — এখনই পাঠান\nগ্রুপে /addpromo, বন্ধ করতে /stoppromo\n\n" +
      "👥 গ্রুপে /ghelp লিখলে গ্রুপের কমান্ড দেখবেন।"
    );
    return true;
  }

  if (cmd === "/setchannel") {
    const ch = restArr[0] || "";
    if (!/^(@\w{4,}|-100\d+)$/.test(ch)) { await say("ব্যবহার: /setchannel @চ্যানেলের_নাম"); return true; }
    await env.DB.put("channel", ch);
    await say(`✅ চ্যানেল সেট: ${ch}\nবটকে ওই চ্যানেলের অ্যাডমিন করুন।`);
    return true;
  }

  if (cmd === "/post") {
    const ch = await env.DB.get("channel");
    if (!ch) { await say("আগে /setchannel @চ্যানেলের_নাম দিন।"); return true; }
    if (!rest) { await say("ব্যবহার: /post আপনার লেখা"); return true; }
    const j = await (await send(env, ch, rest)).json();
    await say(j.ok ? "✅ পোস্ট হয়েছে।" : "❌ পোস্ট হয়নি: " + j.description);
    return true;
  }

  if (cmd === "/setpromo") {
    if (!rest) { await say("ব্যবহার: /setpromo আপনার প্রচারের লেখা"); return true; }
    await env.DB.put("promo", rest);
    await say("✅ প্রচারের লেখা সেভ হয়েছে।\nযে গ্রুপে প্রচার চান, সেখানে বট যোগ করে /addpromo লিখুন।");
    return true;
  }

  if (cmd === "/addpromo" || cmd === "/stoppromo") {
    const name = (restArr[0] || "").replace(/^(https?:\/\/)?t\.me\//, "@");
    if (!/^@\w{4,}$/.test(name)) { await say(`ব্যবহার: ${cmd} @গ্রুপের_নাম`); return true; }
    const chat = await (await tg(env, "getChat", { chat_id: name })).json();
    if (!chat.ok || !["group", "supergroup"].includes(chat.result.type)) { await say("এই নামে কোনো পাবলিক গ্রুপ পাওয়া যায়নি।"); return true; }
    const list = (await getPromoGroups(env)).filter((g) => g !== chat.result.id);
    if (cmd === "/addpromo") {
      const me = await (await tg(env, "getMe", {})).json();
      const m = await (await tg(env, "getChatMember", { chat_id: chat.result.id, user_id: me.result.id })).json();
      if (!m.ok || ["left", "kicked"].includes(m.result.status)) { await say(`⚠️ বট এখনও ${name} গ্রুপে নেই। আগে গ্রুপের অ্যাডমিনের অনুমতি নিয়ে বটকে যোগ করুন, তারপর আবার লিখুন।`); return true; }
      list.push(chat.result.id);
    }
    await putJ(env, "pgroups", list);
    await say(cmd === "/addpromo" ? `✅ ${name} গ্রুপে প্রচার চালু হলো।` : `🛑 ${name} গ্রুপে প্রচার বন্ধ হলো।`);
    return true;
  }

  if (cmd === "/promotime") {
    const h = parseInt(toEn(restArr[0] || ""), 10);
    if (!h || h < 6 || h > 168) { await say("ব্যবহার: /promotime ঘণ্টা (৬ থেকে ১৬৮)"); return true; }
    await env.DB.put("promohours", String(h));
    await say(`✅ প্রতি ${h} ঘণ্টা পরপর প্রচার হবে।`);
    return true;
  }

  if (cmd === "/promonow") {
    const n = await runPromo(env, true);
    await say(n ? `✅ ${n}টা গ্রুপে পাঠানো হয়েছে।` : "কোথাও পাঠানো যায়নি। /setpromo দিয়েছেন কিনা, আর গ্রুপে /addpromo লিখেছেন কিনা দেখুন।");
    return true;
  }

  if (cmd === "/add") {
    // "|" বা "।" দিয়ে আলাদা করা যাবে: প্রথম দুটো চিহ্নে নাম ও দাম, বাকিটা বিবরণ
    const parts = [];
    let cur = rest;
    for (let i = 0; i < 2; i++) {
      const k = cur.search(/[|।]/);
      if (k < 0) break;
      parts.push(cur.slice(0, k).trim());
      cur = cur.slice(k + 1);
    }
    parts.push(cur.trim());
    const [name, price, ...d] = parts;
    const p = parseInt(toEn(price || ""), 10);
    if (!name || !p || p <= 0) {
      await say("ব্যবহার: /add নাম | দাম | বিবরণ(ঐচ্ছিক)\nউদাহরণ: /add ১০০ ডায়মন্ড | 80 | ইনস্ট্যান্ট ডেলিভারি");
      return true;
    }
    const list = await getProducts(env);
    const id = list.reduce((m, x) => Math.max(m, x.id), 0) + 1;
    list.push({ id, name, price: p, desc: d.join("|") });
    await putJ(env, "products", list);
    await say(`✅ প্রোডাক্ট যোগ হয়েছে:\n#${id} ${name} — ৳${p}${d.join(" ") ? "\n" + d.join(" ") : ""}`);
    return true;
  }

  if (cmd === "/products") {
    const list = await getProducts(env);
    await say(list.length ? "📋 প্রোডাক্ট:\n" + list.map((x) => `#${x.id} ${x.name} — ৳${x.price}`).join("\n") : "কোনো প্রোডাক্ট নেই। /add দিয়ে যোগ করুন।");
    return true;
  }

  if (cmd === "/price") {
    const id = parseInt(toEn(restArr[0] || ""), 10);
    const p = parseInt(toEn(restArr[1] || ""), 10);
    const list = await getProducts(env);
    const it = list.find((x) => x.id === id);
    if (!it || !p) { await say("ব্যবহার: /price ID নতুনদাম"); return true; }
    it.price = p;
    await putJ(env, "products", list);
    await say(`✅ #${id} ${it.name} এখন ৳${p}`);
    return true;
  }

  if (cmd === "/del") {
    const id = parseInt(toEn(restArr[0] || ""), 10);
    const list = await getProducts(env);
    const nl = list.filter((x) => x.id !== id);
    if (nl.length === list.length) { await say("এই ID-র প্রোডাক্ট পাওয়া যায়নি।"); return true; }
    await putJ(env, "products", nl);
    await say(`🗑 #${id} মুছে ফেলা হয়েছে।`);
    return true;
  }

  if (cmd === "/setpay") {
    const m = (restArr[0] || "").toLowerCase();
    const num = (restArr[1] || "").replace(/\D/g, "");
    if (!["bkash", "nagad"].includes(m) || num.length < 10) { await say("ব্যবহার: /setpay bkash 01XXXXXXXXX"); return true; }
    const pay = await getJ(env, "pay", {});
    pay[m] = num;
    await putJ(env, "pay", pay);
    await say(`✅ ${m} নম্বর সেট: ${num}`);
    return true;
  }

  if (cmd === "/orders") {
    const pend = await getJ(env, "pending", []);
    if (!pend.length) { await say("✅ কোনো অপেক্ষমাণ অর্ডার নেই।"); return true; }
    for (const id of pend.slice(-10)) {
      const o = await getJ(env, "order:" + id, null);
      if (o) await send(env, env.OWNER_ID, orderText(o), ownerButtons(o.id));
    }
    return true;
  }

  return false;
}

// ---------- কলব্যাক ----------

async function onCallback(cb, env) {
  const uid = cb.from.id;
  const data = cb.data || "";
  await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
  const chatId = cb.message.chat.id;

  if (data === "menu") {
    await clearState(env, uid);
    return edit(env, cb, WELCOME, MENU);
  }

  if (data === "shop") {
    const list = await getProducts(env);
    if (!list.length) return edit(env, cb, "এখনও কোনো প্রোডাক্ট নেই। একটু পরে আবার দেখুন।", BACK);
    const rows = list.map((p) => [{ text: `💎 ${p.name} — ৳${p.price}`, callback_data: "p:" + p.id }]);
    rows.push([{ text: "🏠 মেনু", callback_data: "menu" }]);
    return edit(env, cb, "💎 আমাদের প্রোডাক্ট:", { inline_keyboard: rows });
  }

  if (data.startsWith("p:")) {
    const p = (await getProducts(env)).find((x) => x.id === parseInt(data.slice(2), 10));
    if (!p) return edit(env, cb, "প্রোডাক্টটা আর নেই।", BACK);
    return edit(env, cb, `💎 ${p.name}\n💰 দাম: ৳${p.price}${p.desc ? "\n\n" + p.desc : ""}`, {
      inline_keyboard: [
        [{ text: "🛒 কিনুন", callback_data: "b:" + p.id }],
        [{ text: "⬅️ ফিরে যান", callback_data: "shop" }],
      ],
    });
  }

  if (data.startsWith("b:")) {
    const p = (await getProducts(env)).find((x) => x.id === parseInt(data.slice(2), 10));
    if (!p) return edit(env, cb, "প্রোডাক্টটা আর নেই।", BACK);
    // একসাথে বেশি অপেক্ষমাণ অর্ডার নয়
    const mine = await getJ(env, "uo:" + uid, []);
    let pending = 0;
    for (const id of mine.slice(-5)) {
      const o = await getJ(env, "order:" + id, null);
      if (o && o.status === "pending") pending++;
    }
    if (pending >= 3) return edit(env, cb, "⏳ আপনার ৩টা অর্ডার এখনও যাচাই হচ্ছে। সম্পন্ন হলে নতুন অর্ডার করতে পারবেন।", BACK);
    await setState(env, uid, { step: "ffuid", pid: p.id });
    return edit(env, cb, `🛒 ${p.name} — ৳${p.price}\n\n🎮 আপনার Free Fire **Player ID (UID)** লিখে পাঠান:`.replace(/\*\*/g, ""), {
      inline_keyboard: [[{ text: "❌ বাতিল", callback_data: "menu" }]],
    });
  }

  if (data.startsWith("m:")) {
    const st = await getState(env, uid);
    if (!st || st.step !== "method") return edit(env, cb, "সময় শেষ হয়ে গেছে। আবার শুরু করুন।", BACK);
    const method = data.slice(2);
    const pay = await getJ(env, "pay", {});
    const p = (await getProducts(env)).find((x) => x.id === st.pid);
    if (!p) return edit(env, cb, "প্রোডাক্টটা আর নেই।", BACK);
    if (!pay[method]) return edit(env, cb, "এই পেমেন্ট নম্বর এখনও সেট করা হয়নি। অন্য মাধ্যম বেছে নিন বা মালিকের সাথে যোগাযোগ করুন।", {
      inline_keyboard: [[{ text: "⬅️ ফিরে", callback_data: "b:" + p.id }]],
    });
    st.method = method;
    st.step = "trx";
    await setState(env, uid, st);
    return edit(
      env,
      cb,
      `💳 ${method === "bkash" ? "bKash" : "Nagad"} পেমেন্ট\n\n` +
      `১) এই নম্বরে Send Money করুন: ${pay[method]}\n` +
      `২) টাকার পরিমাণ: ৳${p.price}\n` +
      `৩) পাঠানোর পর পাওয়া **TrxID** এখানে লিখে পাঠান:`.replace(/\*\*/g, ""),
      { inline_keyboard: [[{ text: "❌ বাতিল", callback_data: "menu" }]] }
    );
  }

  if (data === "ai") {
    await setState(env, uid, { step: "ai" });
    return edit(env, cb, "🤖 আপনার প্রশ্ন লিখে পাঠান, আমি সাহায্য করব।", BACK);
  }

  if (data === "my") {
    const ids = (await getJ(env, "uo:" + uid, [])).slice(-8).reverse();
    if (!ids.length) return edit(env, cb, "আপনার কোনো অর্ডার নেই।", BACK);
    const lines = [];
    for (const id of ids) {
      const o = await getJ(env, "order:" + id, null);
      if (o) lines.push(`#${o.id} ${o.product} — ${statusText(o.status)}`);
    }
    return edit(env, cb, "📦 আপনার অর্ডার:\n\n" + lines.join("\n"), BACK);
  }

  // মালিকের সিদ্ধান্ত
  if ((data.startsWith("ok:") || data.startsWith("no:")) && isOwner(env, uid)) {
    const id = parseInt(data.slice(3), 10);
    const o = await getJ(env, "order:" + id, null);
    if (!o) return edit(env, cb, "অর্ডার পাওয়া যায়নি।");
    if (o.status !== "pending") return edit(env, cb, orderText(o) + "\n\n(আগেই: " + statusText(o.status) + ")");
    o.status = data.startsWith("ok:") ? "done" : "rejected";
    await putJ(env, "order:" + id, o);
    const pend = (await getJ(env, "pending", [])).filter((x) => x !== id);
    await putJ(env, "pending", pend);
    await edit(env, cb, orderText(o) + "\n\n" + statusText(o.status));
    await send(
      env,
      o.chatId,
      o.status === "done"
        ? `✅ আপনার অর্ডার #${o.id} (${o.product}) সম্পন্ন হয়েছে! Player ID ${o.ffuid}-এ পাঠানো হয়েছে। ধন্যবাদ 💎`
        : `❌ আপনার অর্ডার #${o.id} গ্রহণ করা যায়নি। পেমেন্ট যাচাই হয়নি। সমস্যা হলে মালিকের সাথে যোগাযোগ করুন।`,
      MENU
    );
    return;
  }
}

// ---------- অর্ডার ----------

const statusText = (s) => ({ pending: "⏳ যাচাই হচ্ছে", done: "✅ সম্পন্ন", rejected: "❌ বাতিল" }[s] || s);
const ownerButtons = (id) => ({
  inline_keyboard: [[{ text: "✅ সম্পন্ন", callback_data: "ok:" + id }, { text: "❌ বাতিল", callback_data: "no:" + id }]],
});
const orderText = (o) =>
  `🛎 অর্ডার #${o.id}\n` +
  `📦 ${o.product} — ৳${o.price}\n` +
  `🎮 Player ID: ${o.ffuid}\n` +
  `💳 ${o.method === "bkash" ? "bKash" : "Nagad"} TrxID: ${o.trx}\n` +
  `👤 ${o.name}${o.username ? " (@" + o.username + ")" : ""} [${o.uid}]`;

async function createOrder(env, from, chatId, st, trx) {
  const p = (await getProducts(env)).find((x) => x.id === st.pid);
  if (!p) {
    await clearState(env, from.id);
    return send(env, chatId, "প্রোডাক্টটা আর নেই।", BACK);
  }
  if (!env.OWNER_ID) return send(env, chatId, "⚠️ দোকান এখনও চালু হয়নি, একটু পরে চেষ্টা করুন।", BACK);

  const id = parseInt((await env.DB.get("oid")) || "0", 10) + 1;
  await env.DB.put("oid", String(id));
  const o = {
    id, uid: from.id, chatId, username: from.username || "",
    name: [from.first_name, from.last_name].filter(Boolean).join(" ") || "ব্যবহারকারী",
    ffuid: st.ffuid, product: p.name, price: p.price, method: st.method, trx,
    status: "pending", at: Date.now(),
  };
  await putJ(env, "order:" + id, o);
  await env.DB.put("trx:" + trx, String(id));
  await putJ(env, "pending", [...(await getJ(env, "pending", [])), id]);
  await putJ(env, "uo:" + from.id, [...(await getJ(env, "uo:" + from.id, [])), id].slice(-10));
  await clearState(env, from.id);

  await send(env, env.OWNER_ID, "🔔 নতুন অর্ডার!\n\n" + orderText(o), ownerButtons(id));
  return send(env, chatId, `✅ অর্ডার #${id} গ্রহণ করা হয়েছে!\n\nপেমেন্ট যাচাই করে শীঘ্রই ডায়মন্ড পাঠানো হবে। অবস্থা দেখতে "আমার অর্ডার" দেখুন।`, MENU);
}

// ---------- AI (Gemini) ----------

async function askAI(env, uid, text) {
  if (!env.GEMINI_API_KEY) return "AI সহায়তা এখনও চালু হয়নি।";
  if (!isOwner(env, uid)) {
    const k = `ai:${uid}:${today()}`;
    const n = parseInt((await env.DB.get(k)) || "0", 10);
    if (n >= parseInt(env.AI_DAILY_LIMIT || "20", 10)) return "আজকের AI প্রশ্নের সীমা শেষ। কাল আবার চেষ্টা করুন, বা মেনু থেকে অর্ডার করুন।";
    await env.DB.put(k, String(n + 1), { expirationTtl: 90000 });
  }

  const products = await getProducts(env);
  const system =
    "তুমি MrTopup নামের টপ-আপ দোকানের বাংলাভাষী সহকারী। সংক্ষেপে (সর্বোচ্চ ৪-৫ লাইন), ভদ্র ও সহজ বাংলায় উত্তর দাও।\n" +
    "বর্তমান প্রোডাক্ট ও দাম:\n" +
    (products.length ? products.map((p) => `- ${p.name}: ৳${p.price}${p.desc ? " (" + p.desc + ")" : ""}`).join("\n") : "- এখনও কোনো প্রোডাক্ট যোগ হয়নি") +
    "\nনিয়ম: দাম বা ডেলিভারির সময় বানিয়ে বলবে না, শুধু উপরের তালিকা থেকে বলবে। কিনতে চাইলে মেনুর 'প্রোডাক্ট দেখুন' বাটন চাপতে বলবে। " +
    "পাসওয়ার্ড, OTP বা কার্ডের তথ্য কখনো চাইবে না। যা জানো না, বলবে মালিক সাহায্য করবেন।";

  const hist = await getJ(env, "h:" + uid, []);
  const contents = [...hist, { role: "user", parts: [{ text }] }];

  let reply = "";
  try {
    const model = env.GEMINI_MODEL || "gemini-flash-latest";
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      // Gemini আটকে গেলে পুরো বট যেন বসে না থাকে
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents,
        generationConfig: { maxOutputTokens: 1000, temperature: 0.6 },
      }),
    });
    const j = await r.json();
    reply = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
    if (!reply && j.error) reply = "";
  } catch (e) {
    reply = "";
  }
  if (!reply) return "দুঃখিত, এখন উত্তর দিতে পারছি না। একটু পরে আবার চেষ্টা করুন।";

  await putJ(env, "h:" + uid, [...contents, { role: "model", parts: [{ text: reply }] }].slice(-6), 3600);
  return reply.slice(0, 3500);
}
