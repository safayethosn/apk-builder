// MrTopup Help Bot — Cloudflare Worker
// ZIP → আইকন → পারমিশন → (পুশ হলে google-services.json) → APK
// Variables: TELEGRAM_BOT_TOKEN, GH_TOKEN, GH_REPO, WEBHOOK_SECRET, ALLOWED_USER
// Variables (ঐচ্ছিক): OWNER_ID (মালিকের ID, /push ও /apps শুধু ওঁর জন্য), DAILY_LIMIT (প্রতি ব্যবহারকারীর দৈনিক বিল্ড, ডিফল্ট 3)
//   ALLOWED_USER-এ এক বা একাধিক ID (কমা দিয়ে, যেমন 111,222) দিলে শুধু তারাই বট ব্যবহার করতে পারবে; মুছে ফেললে সবাই পারবে
// Secret (পুশ নোটিফিকেশনের জন্য): FIREBASE_SA  (Firebase service account JSON-এর পুরো লেখা)
// KV binding: ICONS

const PERMS = [
  ["push", "🔔 পুশ নোটিফিকেশন"],
  ["notif", "🔕 লোকাল নোটিফিকেশন"],
  ["storage", "📁 স্টোরেজ"],
  ["call", "📞 কল"],
  ["camera", "📷 ক্যামেরা"],
  ["mic", "🎤 মাইক্রোফোন"],
  ["location", "📍 লোকেশন"],
  ["vibrate", "📳 ভাইব্রেশন"],
];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // অ্যাপ থেকে ডিভাইস টোকেন রেজিস্টার
    if (url.pathname === "/register") {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
      if (request.method === "POST") return handleRegister(request, env);
    }

    if (request.method !== "POST") return new Response("Bot is running");
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
      return new Response("forbidden", { status: 403 });
    }
    const update = await request.json();
    try {
      if (update.callback_query) await onCallback(update.callback_query, env, url.origin);
      else if (update.message) await onMessage(update.message, env, url.origin);
    } catch (e) {
      const id = update.message?.chat.id || update.callback_query?.message?.chat.id;
      if (id) await tg(env, "sendMessage", { chat_id: id, text: "⚠️ সমস্যা হয়েছে: " + e.message });
    }
    return new Response("ok");
  },
};

const idList = (v) => String(v || "").split(",").map((x) => x.trim()).filter(Boolean);
const allowed = (env, uid) => !env.ALLOWED_USER || idList(env.ALLOWED_USER).includes(String(uid));
const isOwner = (env, uid) => String(uid) === (idList(env.OWNER_ID)[0] || idList(env.ALLOWED_USER)[0] || "none");
async function underLimit(env, uid) {
  if (isOwner(env, uid)) return true;
  const k = `n:${uid}:${new Date().toISOString().slice(0, 10)}`;
  const n = parseInt((await env.ICONS.get(k)) || "0", 10);
  if (n >= parseInt(env.DAILY_LIMIT || "3", 10)) return false;
  await env.ICONS.put(k, String(n + 1), { expirationTtl: 90000 });
  return true;
}
const key = (uid) => "s:" + uid;
const getState = async (env, uid) => JSON.parse((await env.ICONS.get(key(uid))) || "null");
const putState = (env, uid, s) => env.ICONS.put(key(uid), JSON.stringify(s), { expirationTtl: 3600 });

const ICON_ASK = "🖼️ এবার অ্যাপের আইকনের ছবি পাঠান (স্কয়ার হলে ভালো)।";
const ICON_KB = { reply_markup: { inline_keyboard: [[{ text: "⏭️ স্কিপ (ডিফল্ট আইকন)", callback_data: "skip" }]] } };
function cleanName(t) {
  return String(t).replace(/[<>&"'`$\\\n\r]/g, "").trim().slice(0, 30);
}
function askName(say, what, name, moreBtn) {
  const rows = [[{ text: `⏭️ "${name.slice(0, 25)}" নামই থাক`, callback_data: "keepname" }]];
  if (moreBtn) rows.push([{ text: "➕ আরও ফাইল আছে (ZIP বানান)", callback_data: "morefiles" }]);
  return say(`✅ ${what}\n\n✏️ অ্যাপের নাম কী হবে? লিখে পাঠান (ফোনের হোম স্ক্রিনে এই নাম দেখাবে)।`, {
    reply_markup: { inline_keyboard: rows },
  });
}
function slugOf(name) {
  let slug = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!slug || /^[0-9]/.test(slug)) slug = "app" + slug;
  return slug;
}

async function onMessage(msg, env, origin) {
  const chatId = msg.chat.id;
  const uid = msg.from.id;
  const say = (text, extra = {}) => tg(env, "sendMessage", { chat_id: chatId, text, ...extra });

  if (msg.text && msg.text.startsWith("/id")) return say("🆔 আপনার টেলিগ্রাম ID: " + uid);

  if (!allowed(env, uid)) {
    return say("⛔ এই বট ব্যবহারের অনুমতি আপনার নেই।\n\n🆔 আপনার ID: " + uid + "\nঅনুমতি পেতে এই নম্বরটা বটের মালিককে পাঠান।");
  }

  if (msg.text && msg.text.startsWith("/start")) {
    return say(
      "👋 আসসালামু আলাইকুম!\n\n" +
      "ধাপগুলো:\n1️⃣ ZIP, HTML ফাইল বা HTML কোড পাঠান (index.html না থাকলেও চলবে)\n" +
      "2️⃣ আইকনের ছবি পাঠান (বা স্কিপ করুন)\n3️⃣ পারমিশন বেছে নিন\n4️⃣ APK পেয়ে যাবেন\n\n" +
      "অ্যাপের নাম দিতে চাইলে ZIP-এর সাথে caption-এ লিখুন। বাতিল করতে /cancel।\n\n" +
      "📦 অনেকগুলো আলাদা ফাইল থাকলে: /zip লিখে ফাইলগুলো পাঠান, শেষে /done\n\n" +
      "🔔 পুশ পাঠাতে: /push অ্যাপের-slug টাইটেল | বার্তা\n📋 অ্যাপের তালিকা: /apps"
    );
  }
  if (msg.text && msg.text.startsWith("/cancel")) {
    await env.ICONS.delete(key(uid));
    await clearCollected(env, uid);
    return say("❌ বাতিল করা হয়েছে। নতুন করে ZIP পাঠান।");
  }

  // ZIP মোড: অনেক ফাইল জমিয়ে ZIP বানানো
  if (msg.text && /^\/zip\b/.test(msg.text)) {
    await clearCollected(env, uid);
    await putState(env, uid, { step: "collect" });
    return say("📦 ZIP মোড চালু।\n\nএবার সব ফাইল (html, css, js, ছবি ইত্যাদি) একে একে বা একসাথে পাঠান। প্রতিটা ফাইলে 👍 দেখাবে।\n\nসব পাঠানো হলে /done লিখুন। বাতিল করতে /cancel।");
  }
  if (msg.text && /^\/done\b/.test(msg.text)) {
    const cur = await getState(env, uid);
    if (!cur || cur.step !== "collect") return say("আগে /zip লিখে ফাইল পাঠান।");
    return finishZip(env, chatId, uid, say);
  }

  // রেজিস্টার হওয়া অ্যাপের তালিকা
  if (msg.text && msg.text.startsWith("/apps")) {
    if (!isOwner(env, uid)) return say("⛔ এই কমান্ড শুধু বটের মালিকের জন্য।");
    const l = await env.ICONS.list({ prefix: "app:" });
    if (!l.keys.length) return say("এখনও কোনো অ্যাপ পুশের জন্য রেজিস্টার হয়নি।");
    return say("📋 রেজিস্টার হওয়া অ্যাপ:\n" + l.keys.map((k) => "• " + k.name.slice(4)).join("\n"));
  }

  // পুশ নোটিফিকেশন পাঠানো: /push slug টাইটেল | বার্তা
  if (msg.text && msg.text.startsWith("/push")) {
    if (!isOwner(env, uid)) return say("⛔ এই কমান্ড শুধু বটের মালিকের জন্য।");
    const m = msg.text.match(/^\/push\s+(\S+)\s+([\s\S]+)$/);
    if (!m) return say("ব্যবহার: /push অ্যাপের-slug টাইটেল | বার্তা\nউদাহরণ: /push chandpurffwwwcomplete নতুন অফার | আজ ১০% ছাড়!");
    const [title, ...rest] = m[2].split("|");
    const body = rest.join("|").trim() || title.trim();
    const r = await sendPush(env, m[1], rest.length ? title.trim() : "নোটিফিকেশন", body);
    return say(r.ok ? "✅ নোটিফিকেশন পাঠানো হয়েছে।" : "❌ পাঠানো যায়নি: " + r.error);
  }

  // ZIP মোডে ফাইল জমানো
  if (msg.document) {
    const cur = await getState(env, uid);
    if (cur && cur.step === "collect") {
      const n = await addCollected(env, uid, msg);
      if (n === "limit") return say("⚠️ সর্বোচ্চ ৫০টা ফাইল নেওয়া যায়। এবার /done লিখুন।");
      await tg(env, "setMessageReaction", { chat_id: chatId, message_id: msg.message_id, reaction: [{ type: "emoji", emoji: "👍" }] });
      return;
    }
  }

  // google-services.json (পুশের জন্য)
  if (msg.document && /^google-services.*\.json$/i.test(msg.document.file_name || "")) {
    const st = await getState(env, uid);
    if (!st || st.step !== "gs") return say("📦 আগে ZIP পাঠান, তারপর পারমিশনে 'পুশ নোটিফিকেশন' বেছে নিন।");
    st.gs = msg.document.file_id;
    await putState(env, uid, st);
    if (!(await underLimit(env, uid))) return say("⏳ আজকের বিল্ডের সীমা শেষ। কাল আবার চেষ্টা করুন।");
    const status = await dispatch(env, chatId, st, origin);
    if (status === 204) {
      await env.ICONS.delete(key(uid));
      return say(`⏳ "${st.name}" বানানো শুরু হয়েছে।\n৩-৬ মিনিট পর APK এখানে চলে আসবে।`);
    }
    return say(`❌ GitHub-এ কাজ শুরু করা গেল না (কোড ${status})।`);
  }

  // অ্যাপের নাম লেখা
  if (msg.text && !msg.text.startsWith("/")) {
    const cur = await getState(env, uid);
    if (cur && cur.step === "name") {
      const nm = cleanName(msg.text);
      if (!nm) return say("⚠️ নামটা ঠিক হয়নি। আবার লিখুন (সর্বোচ্চ ৩০ অক্ষর)।");
      cur.name = nm;
      cur.step = "icon";
      await putState(env, uid, cur);
      return say(`✅ অ্যাপের নাম: "${nm}"\n\n` + ICON_ASK, ICON_KB);
    }
  }

  // চ্যাটে সরাসরি পেস্ট করা HTML কোড
  if (msg.text && !msg.text.startsWith("/") && /<\s*(!doctype|html|head|body|script|style|div)\b/i.test(msg.text)) {
    const fileId = await sendCodeAsFile(env, chatId, msg.text);
    if (!fileId) return say("⚠️ কোড প্রসেস করা যায়নি। কোডটা .html ফাইল বানিয়ে পাঠান।");
    const t = msg.text.match(/<title[^>]*>([^<]{1,30})<\/title>/i);
    const name = (t ? t[1].trim() : "My App") || "My App";
    await putState(env, uid, { zip: fileId, kind: "file", fname: "index.html", name, slug: slugOf(name), icon: "", gs: "", perms: [], step: "name" });
    return askName(say, "কোড পেয়েছি", name);
  }

  // ধাপ ১: ZIP
  if (msg.document && /\.zip$/i.test(msg.document.file_name || "")) {
    const name = (msg.caption || msg.document.file_name.replace(/\.zip$/i, "")).trim().slice(0, 30) || "My App";
    await putState(env, uid, { zip: msg.document.file_id, kind: "zip", name, slug: slugOf(name), icon: "", gs: "", perms: [], step: "name" });
    return askName(say, "ZIP পেয়েছি", name);
  }

  // ধাপ ২: আইকন
  const isImg = msg.photo || (msg.document && (msg.document.mime_type || "").startsWith("image/"));
  if (isImg) {
    const st = await getState(env, uid);
    if (st && st.step === "name") return say("✏️ আগে অ্যাপের নাম লিখে পাঠান (বা নামই থাক বাটন চাপুন), তারপর আইকন নেব।");
    if (!st || st.step !== "icon") return say("📦 আগে ZIP ফাইল পাঠান, তারপর আইকন চাইব।");
    st.icon = msg.photo ? msg.photo[msg.photo.length - 1].file_id : msg.document.file_id;
    st.step = "perms";
    await putState(env, uid, st);
    return say("🖼️ আইকন পেয়েছি ✅\n\n🔐 অ্যাপে কী কী পারমিশন লাগবে বেছে নিন, শেষে 'বানান' চাপুন:", {
      reply_markup: permsKeyboard(st.perms),
    });
  }

  // একসাথে পাঠানো অনেক ফাইল (অ্যালবাম): নিজে জমা করে একবারই জিজ্ঞেস করবে
  if (msg.document && msg.media_group_id) {
    await addCollected(env, uid, msg);
    await new Promise((r) => setTimeout(r, 2500));
    const all = await listCollected(env, uid);
    const mine = all.filter((f) => f.g === msg.media_group_id);
    // অ্যালবামের শেষ ফাইলের হ্যান্ডলারই প্রশ্ন করবে
    if (mine.length && mine[mine.length - 1].mid === msg.message_id) {
      return say(`📦 ${all.length}টা ফাইল পেয়েছি।\n\nআরও ফাইল থাকলে এখনই পাঠিয়ে দিন, তারপর বাটন চাপুন।`, {
        reply_markup: { inline_keyboard: [[{ text: "✅ ZIP বানিয়ে এগিয়ে যান", callback_data: "zipgo" }]] },
      });
    }
    return;
  }

  // একক ফাইল (.html, .js, .css ইত্যাদি)
  if (msg.document) {
    const fname = (msg.document.file_name || "index.html").replace(/[^A-Za-z0-9._-]/g, "_");
    const name = (msg.caption || fname.replace(/\.[^.]+$/, "")).trim().slice(0, 30) || "My App";
    await clearCollected(env, uid);
    await putState(env, uid, { zip: msg.document.file_id, kind: "file", fname, name: name === "index" ? "My App" : name, slug: slugOf(name === "index" ? "My App" : name), icon: "", gs: "", perms: [], step: "name", orig: { id: msg.document.file_id, name: msg.document.file_name || fname, mid: msg.message_id } });
    return askName(say, "ফাইল পেয়েছি", name === "index" ? "My App" : name, true);
  }

  return say("📦 ZIP, HTML ফাইল বা HTML কোড পাঠান।");
}

async function onCallback(cb, env, origin) {
  const uid = cb.from.id;
  const chatId = cb.message.chat.id;
  const msgId = cb.message.message_id;
  const answer = (text) => tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text });

  if (!allowed(env, uid)) return answer("অনুমতি নেই");

  if (cb.data === "zipgo") {
    await answer("ZIP বানাচ্ছি…");
    return finishZip(env, chatId, uid, (text, extra = {}) => tg(env, "sendMessage", { chat_id: chatId, text, ...extra }));
  }

  const st = await getState(env, uid);
  if (!st) return answer("সময় শেষ, নতুন করে ZIP পাঠান");

  if (cb.data === "morefiles" && st.step === "name" && st.orig) {
    await clearCollected(env, uid);
    await env.ICONS.put(`c:${uid}:${st.orig.mid}`, JSON.stringify({ id: st.orig.id, name: st.orig.name, mid: st.orig.mid }), { expirationTtl: 3600 });
    await putState(env, uid, { step: "collect" });
    await answer("ZIP মোড");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId,
      text: "📦 ZIP মোড চালু। এই ফাইলটা যোগ হয়েছে।\n\nবাকি ফাইলগুলো পাঠান, শেষে /done লিখুন।",
    });
  }

  if (cb.data === "keepname" && st.step === "name") {
    st.step = "icon";
    await putState(env, uid, st);
    await answer("ঠিক আছে");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId,
      text: `✅ অ্যাপের নাম: "${st.name}"\n\n` + ICON_ASK,
      reply_markup: ICON_KB.reply_markup,
    });
  }

  if (cb.data === "skip" && st.step === "icon") {
    st.step = "perms";
    await putState(env, uid, st);
    await answer("ডিফল্ট আইকন");
    return tg(env, "editMessageText", {
      chat_id: chatId, message_id: msgId,
      text: "🔐 অ্যাপে কী কী পারমিশন লাগবে বেছে নিন, শেষে 'বানান' চাপুন:",
      reply_markup: permsKeyboard(st.perms),
    });
  }

  if (cb.data.startsWith("p:") && st.step === "perms") {
    const k = cb.data.slice(2);
    st.perms = st.perms.includes(k) ? st.perms.filter((x) => x !== k) : [...st.perms, k];
    await putState(env, uid, st);
    await answer("✔️");
    return tg(env, "editMessageReplyMarkup", {
      chat_id: chatId, message_id: msgId, reply_markup: permsKeyboard(st.perms),
    });
  }

  if (cb.data === "go" && st.step === "perms") {
    // পুশ বেছে নিলে আগে google-services.json লাগবে
    if (st.perms.includes("push") && !st.gs) {
      st.step = "gs";
      await putState(env, uid, st);
      await answer("google-services.json লাগবে");
      return tg(env, "editMessageText", {
        chat_id: chatId, message_id: msgId,
        text:
          "🔔 পুশ নোটিফিকেশনের জন্য Firebase-এর একটা ফাইল লাগবে:\n\n" +
          "1. console.firebase.google.com → আপনার প্রজেক্ট → Project settings → Your apps → Add app → Android\n" +
          "2. Android package name হিসেবে ঠিক এটা দিন:\n" + "com.mrtopup." + slugOf(st.slug || st.name) + "\n" +
          "3. Register app চাপুন, তারপর google-services.json ডাউনলোড করুন\n" +
          "4. ফাইলটা (নাম না বদলে) এখানে পাঠান — পাঠানোর সাথে সাথেই বিল্ড শুরু হবে।\n\n" +
          "(পুশ পাঠাতে অ্যাপের slug: " + slugOf(st.slug || st.name) + ")",
      });
    }
    if (!(await underLimit(env, uid))) {
      await answer("সীমা শেষ");
      return tg(env, "sendMessage", { chat_id: chatId, text: "⏳ আজকের বিল্ডের সীমা শেষ। কাল আবার চেষ্টা করুন।" });
    }
    const status = await dispatch(env, chatId, st, origin);
    if (status === 204) {
      await env.ICONS.delete(key(uid));
      await answer("শুরু হচ্ছে");
      return tg(env, "editMessageText", {
        chat_id: chatId, message_id: msgId,
        text: `⏳ "${st.name}" বানানো শুরু হয়েছে।\n৩-৬ মিনিট পর APK এখানে চলে আসবে।`,
      });
    }
    await answer("ব্যর্থ");
    return tg(env, "sendMessage", {
      chat_id: chatId,
      text: `❌ GitHub-এ কাজ শুরু করা গেল না (কোড ${status})। GH_TOKEN আর GH_REPO ঠিক আছে কিনা দেখুন।`,
    });
  }
  return answer("…");
}

async function dispatch(env, chatId, st, origin) {
  const res = await fetch(
    `https://api.github.com/repos/${env.GH_REPO}/actions/workflows/build.yml/dispatches`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.GH_TOKEN}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "mrtopup-help-bot",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ref: "main",
        inputs: {
          file_id: st.zip,
          src_kind: st.kind === "file" ? "file:" + (st.fname || "index.html") : "zip",
          chat_id: String(chatId),
          app_name: st.name,
          app_id: "com.mrtopup." + slugOf(st.slug || st.name),
          icon_id: st.icon || "",
          perms: st.perms.join(","),
          gs_id: st.gs || "",
          worker_url: origin,
        },
      }),
    }
  );
  return res.status;
}

function permsKeyboard(selected) {
  const rows = [];
  for (let i = 0; i < PERMS.length; i += 2) {
    rows.push(
      PERMS.slice(i, i + 2).map(([k, label]) => ({
        text: (selected.includes(k) ? "✅ " : "⬜ ") + label.replace(/^\S+\s/, ""),
        callback_data: "p:" + k,
      }))
    );
  }
  rows.push([{ text: "🚀 বানান", callback_data: "go" }]);
  return { inline_keyboard: rows };
}

function tg(env, method, body) {
  return fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// ---------- Firebase (FCM) ----------

const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlStr = (s) => b64url(new TextEncoder().encode(s));

async function getAccessToken(env) {
  const sa = JSON.parse(env.FIREBASE_SA);
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64urlStr(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/cloud-platform",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    })
  );
  const pem = sa.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const k = await crypto.subtle.importKey(
    "pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", k, new TextEncoder().encode(header + "." + claim));
  const jwt = header + "." + claim + "." + b64url(sig);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=" + jwt,
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("Firebase টোকেন পাওয়া যায়নি: " + (j.error_description || j.error));
  return j.access_token;
}

async function handleRegister(request, env) {
  const h = { ...CORS, "Content-Type": "application/json" };
  try {
    const { app, token } = await request.json();
    if (!/^com\.mrtopup\.[a-z0-9]+$/.test(app || "") || !token || token.length > 500) {
      return new Response('{"ok":false}', { status: 400, headers: h });
    }
    const slug = app.slice("com.mrtopup.".length);
    const at = await getAccessToken(env);
    const r = await fetch("https://iid.googleapis.com/iid/v1:batchAdd", {
      method: "POST",
      headers: { Authorization: "Bearer " + at, "Content-Type": "application/json", access_token_auth: "true" },
      body: JSON.stringify({ to: "/topics/app_" + slug, registration_tokens: [token] }),
    });
    if (r.ok) await env.ICONS.put("app:" + slug, String(Date.now()));
    return new Response(JSON.stringify({ ok: r.ok }), { status: r.ok ? 200 : 502, headers: h });
  } catch (e) {
    return new Response('{"ok":false}', { status: 500, headers: h });
  }
}

async function sendPush(env, slug, title, body) {
  try {
    const sa = JSON.parse(env.FIREBASE_SA);
    const at = await getAccessToken(env);
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
      method: "POST",
      headers: { Authorization: "Bearer " + at, "Content-Type": "application/json" },
      body: JSON.stringify({ message: { topic: "app_" + slug, notification: { title, body } } }),
    });
    if (r.ok) return { ok: true };
    return { ok: false, error: (await r.text()).slice(0, 300) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ---------- ZIP বানানো ----------

const MAX_FILES = 50;
const MAX_TOTAL = 15 * 1024 * 1024;

async function addCollected(env, uid, msg) {
  if ((await listCollected(env, uid)).length >= MAX_FILES) return "limit";
  const name = msg.document.file_name || "file";
  // প্রতিটা ফাইল আলাদা কী-তে, যাতে একসাথে এলে একটা আরেকটাকে মুছে না দেয়
  await env.ICONS.put(`c:${uid}:${msg.message_id}`, JSON.stringify({ id: msg.document.file_id, name, mid: msg.message_id, g: msg.media_group_id || "" }), { expirationTtl: 3600 });
  return "ok";
}
async function listCollected(env, uid) {
  const l = await env.ICONS.list({ prefix: `c:${uid}:` });
  const items = await Promise.all(l.keys.map(async (k) => JSON.parse((await env.ICONS.get(k.name)) || "null")));
  return items.filter(Boolean).sort((a, b) => a.mid - b.mid);
}
async function clearCollected(env, uid) {
  const l = await env.ICONS.list({ prefix: `c:${uid}:` });
  await Promise.all(l.keys.map((k) => env.ICONS.delete(k.name)));
}

const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
// কম্প্রেশন ছাড়া (store) সাধারণ ZIP ফাইল
function makeZip(files) {
  const enc = new TextEncoder();
  const d = new Date();
  const dosTime = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  const dosDate = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
    lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true); lh.setUint32(14, crc, true);
    lh.setUint32(18, f.data.length, true); lh.setUint32(22, f.data.length, true); lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
    ch.setUint16(12, dosTime, true); ch.setUint16(14, dosDate, true); ch.setUint32(16, crc, true);
    ch.setUint32(20, f.data.length, true); ch.setUint32(24, f.data.length, true); ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const cdSize = central.reduce((n, x) => n + x.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}

async function finishZip(env, chatId, uid, say) {
  const items = await listCollected(env, uid);
  if (!items.length) return say("⚠️ কোনো ফাইল পাইনি। আগে ফাইল পাঠান, তারপর /done লিখুন।");
  await tg(env, "sendChatAction", { chat_id: chatId, action: "upload_document" });

  const used = new Set();
  const files = [];
  let total = 0;
  for (const it of items) {
    const g = await (await tg(env, "getFile", { file_id: it.id })).json();
    if (!g.ok) return say(`⚠️ "${it.name}" ফাইলটা পড়া যায়নি (২০ MB-র বড় ফাইল নেওয়া যায় না)।`);
    const data = new Uint8Array(await (await fetch(`https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${g.result.file_path}`)).arrayBuffer());
    total += data.length;
    if (total > MAX_TOTAL) return say("⚠️ ফাইলগুলো মিলিয়ে ১৫ MB-র বেশি। কিছু ফাইল কমিয়ে আবার চেষ্টা করুন।");
    // নামে থাকা অদ্ভুত চিহ্ন বাদ, একই নাম থাকলে সংখ্যা জুড়ে দেওয়া
    let nm = it.name.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "file";
    const dot = nm.lastIndexOf(".");
    const base = dot > 0 ? nm.slice(0, dot) : nm;
    const ext = dot > 0 ? nm.slice(dot) : "";
    for (let i = 2; used.has(nm.toLowerCase()); i++) nm = `${base}_${i}${ext}`;
    used.add(nm.toLowerCase());
    files.push({ name: nm, data });
  }

  const zip = makeZip(files);
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("caption", `📦 ZIP তৈরি: ${files.length}টা ফাইল`);
  fd.append("document", zip, "app.zip");
  const j = await (await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, { method: "POST", body: fd })).json();
  if (!j.ok) return say("⚠️ ZIP পাঠানো যায়নি: " + (j.description || ""));

  await clearCollected(env, uid);
  const name = "My App";
  await putState(env, uid, { zip: j.result.document.file_id, kind: "zip", name, slug: slugOf(name), icon: "", gs: "", perms: [], step: "name" });
  return askName(say, `ZIP তৈরি হয়েছে (${files.length}টা ফাইল)`, name);
}

async function sendCodeAsFile(env, chatId, code) {
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("document", new Blob([code], { type: "text/html" }), "index.html");
  const r = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendDocument`, { method: "POST", body: fd });
  const j = await r.json();
  return j.result && j.result.document ? j.result.document.file_id : null;
        }
