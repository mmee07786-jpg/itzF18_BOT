const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ActionRowBuilder, StringSelectMenuBuilder } = require('discord.js');
const fs = require('fs');
const path = require('path');

// ═══════════════════════════════════════════════
//  ⚡ الاختصارات (SHORTCUTS)
//  /shortcut-add كلمة → يسألك شنو الأمر → بعدها تكتب (الكلمة + المنشن + السبب)
//
//  الاستخدام:
//   طرد / باند :  <الكلمة> @user السبب
//   تايم اوت   :  <الكلمة> @user السبب        (10 دقائق تلقائياً)
//   مسح        :  <الكلمة> 20                 (يمسح 20 رسالة)
//                 <الكلمة> 20 @user           (يمسح رسائل العضو فقط)
// ═══════════════════════════════════════════════

// 📁 مكان الحفظ: افتراضياً نفس المكان القديم. إذا استضافتك تمسح الملفات عند الريستارت،
//    حط متغير DATA_DIR يشير لمجلد دائم (Volume / Persistent Storage)
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..');
const DATA_FILE = path.join(DATA_DIR, 'shortcuts_data.json');
const BACKUP_FILE = DATA_FILE + '.bak';
const TAG = '[shortcuts]';
const SAVE_WARN = "\n⚠️ | تنبيه: ما قدرت أحفظ التعديل بشكل دائم، وراح يضيع عند الريستارت (شوف الكونسل).";
// 👁️ false = الأوامر تظهر بقائمة السلاش لكل الأعضاء (والتنفيذ يبقى للأدمن فقط بفحص canManage)
//    true  = تظهر للأدمن فقط (وتختفي عند أي شخص ما عنده Administrator أو إذا الإدارة غيّرت صلاحياتها من Integrations)
const ADMIN_ONLY_VISIBILITY = false;
const DEFAULT_PERMS = ADMIN_ONLY_VISIBILITY ? PermissionFlagsBits.Administrator : null;
const EMBED_COLOR = 0x8B0000;
const TIMEOUT_MS = 10 * 60 * 1000; // 10 دقائق

// ⚙️ الصلاحيات: فقط اللي عنده صلاحية Administrator بالسيرفر (ما في يوزرات ثابتة)

// الأوامر المتاحة (تقدر تضيف أمر جديد هنا مستقبلاً)
const ACTIONS = {
    kick:    { label: 'طرد (Kick)',               emoji: '👢', perm: PermissionFlagsBits.KickMembers,    done: 'طرد' },
    ban:     { label: 'باند (Ban)',               emoji: '🔨', perm: PermissionFlagsBits.BanMembers,     done: 'باند' },
    timeout: { label: 'تايم اوت (10 دقائق)',      emoji: '⏳', perm: PermissionFlagsBits.ModerateMembers, done: 'تايم اوت لمدة 10 دقائق' },
    clear:   { label: 'مسح رسائل (Clear)',        emoji: '🧹', perm: PermissionFlagsBits.ManageMessages, done: 'مسح' }
};

function usageFor(word, actionKey) {
    if (actionKey === 'clear') return `\`${word} 20\` أو \`${word} 20 @user\``;
    return `\`${word} @user السبب\``;
}

// ───── تخزين سريع بالذاكرة ─────
const MONGO_URI = process.env.MONGODB_URI || process.env.MONGO_URI || '';
const STORE_KEY = TAG.replace(/[\[\]]/g, '');
let cache = null;
let mongoCol = null;
let writeChain = Promise.resolve();

function readValid(file) {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('صيغة الملف غير صحيحة');
    return d;
}

// 💾 كتابة آمنة بالملف المحلي: ملف مؤقت ثم تبديل + نسخة احتياطية (انقطاع الكتابة ما يتلف شي)
function writeFileSafe(json) {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        const tmp = DATA_FILE + '.tmp';
        const fd = fs.openSync(tmp, 'w');
        try {
            fs.writeSync(fd, json);
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, DATA_FILE);
        try { fs.copyFileSync(DATA_FILE, BACKUP_FILE); } catch (_) {}
        return true;
    } catch (e) {
        console.error(`${TAG} فشل الحفظ بالملف المحلي: ${e.message}`);
        return false;
    }
}

// 📥 قراءة الملف المحلي: الأساسي ← الاحتياطي (الملف التالف ما ينمسح، ينحفظ منه نسخة .corrupt)
function loadFromFile() {
    for (const file of [DATA_FILE, BACKUP_FILE]) {
        if (!fs.existsSync(file)) continue;
        try {
            const d = readValid(file);
            if (file === BACKUP_FILE) {
                console.warn(`${TAG} الملف الأساسي تالف أو مفقود، تم الاسترجاع من النسخة الاحتياطية.`);
                writeFileSafe(JSON.stringify(d, null, 4));
            }
            return d;
        } catch (e) {
            console.error(`${TAG} فشل قراءة ${file}: ${e.message}`);
            try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch (_) {}
        }
    }
    return null;
}

// ☁️ اتصال MongoDB مشترك بين الملفات الثلاثة (اتصال واحد فقط)
async function getMongoCollection() {
    if (!global.__botMongo) {
        const { MongoClient } = require('mongodb');
        global.__botMongo = new MongoClient(MONGO_URI, { serverSelectionTimeoutMS: 10000 }).connect();
    }
    const client = await global.__botMongo;
    return client.db(process.env.MONGODB_DB || 'discord_bot').collection('bot_data');
}

// 🚀 التحميل عند التشغيل: MongoDB (دائم) ← إذا فاضية ننقل الملف القديم ← إذا ما في MongoDB نستخدم الملف
const ready = (async () => {
    if (MONGO_URI) {
        try {
            mongoCol = await getMongoCollection();
            const doc = await mongoCol.findOne({ _id: STORE_KEY });
            if (doc && typeof doc.json === 'string') {
                cache = JSON.parse(doc.json);
                console.log(`${TAG} ✅ تم تحميل بيانات ${Object.keys(cache).length} سيرفر من MongoDB`);
                return;
            }
            const old = loadFromFile();
            cache = old || {};
            await mongoCol.replaceOne({ _id: STORE_KEY }, { _id: STORE_KEY, json: JSON.stringify(cache), updatedAt: new Date() }, { upsert: true });
            console.log(`${TAG} ✅ MongoDB جاهزة (${old ? 'تم نقل البيانات القديمة إليها' : 'بداية جديدة'})`);
            return;
        } catch (e) {
            mongoCol = null;
            console.error(`${TAG} ❌ فشل الاتصال بـ MongoDB: ${e.message}\n${TAG} راح أستخدم الملف المحلي (التعديلات ممكن تضيع عند الريستارت!)`);
        }
    } else {
        console.warn(`${TAG} ⚠️ ما في MONGODB_URI — الحفظ بملف محلي فقط (يضيع إذا الاستضافة تمسح الملفات عند الريستارت).`);
    }
    cache = loadFromFile() || {};
    console.log(`${TAG} تم تحميل بيانات ${Object.keys(cache).length} سيرفر من ${DATA_FILE}`);
})();

function load() {
    if (!cache) cache = {};
    return cache;
}

// 💾 حفظ: دايماً بالملف المحلي + MongoDB إذا مفعّلة. يرجع true إذا انحفظ بمكان دائم
function save() {
    const json = JSON.stringify(load(), null, 4);
    const fileOk = writeFileSafe(json);
    if (!mongoCol) return Promise.resolve(fileOk);
    const job = writeChain
        .then(() => mongoCol.replaceOne({ _id: STORE_KEY }, { _id: STORE_KEY, json, updatedAt: new Date() }, { upsert: true }))
        .then(() => true, e => { console.error(`${TAG} فشل الحفظ بـ MongoDB: ${e.message}`); return false; });
    writeChain = job;
    return job;
}

function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

function canManage(interaction) {
    return Boolean(interaction.memberPermissions && interaction.memberPermissions.has(PermissionFlagsBits.Administrator));
}

const pendingShortcuts = new Map(); // userId → { word, ts }

// ───── تنفيذ المسح ─────
async function runClear(message, ids, reasonText) {
    const m = reasonText.match(/\d{1,3}/);
    let count = m ? parseInt(m[0], 10) : 10;
    count = Math.min(Math.max(count, 1), 100);

    const ch = message.channel;
    await message.delete().catch(() => {});

    let deleted = 0;
    try {
        if (ids.length > 0) {
            const fetched = await ch.messages.fetch({ limit: 100 });
            const targets = fetched.filter(msg => ids.includes(msg.author.id)).first(count);
            if (targets.length > 0) {
                const res = await ch.bulkDelete(targets, true);
                deleted = res.size;
            }
        } else {
            const res = await ch.bulkDelete(count, true);
            deleted = res.size;
        }
    } catch (e) {
        const err = await ch.send("❌ | ما قدرت أمسح (تأكد إن البوت عنده صلاحية Manage Messages).").catch(() => null);
        if (err) setTimeout(() => err.delete().catch(() => {}), 5000);
        return true;
    }

    const note = await ch.send({ content: `🧹 | تم مسح \`${deleted}\` رسالة.`, allowedMentions: { parse: [] } }).catch(() => null);
    if (note) setTimeout(() => note.delete().catch(() => {}), 3000);
    return true;
}

module.exports = {
    shortcutAddCommand: new SlashCommandBuilder()
        .setName('shortcut-add')
        .setDefaultMemberPermissions(DEFAULT_PERMS)
        .setDMPermission(false)
        .setDescription('إنشاء اختصار (كلمة) لأمر طرد / باند / تايم اوت / مسح')
        .addStringOption(o => o.setName('word').setDescription('الكلمة المختصرة (كلمة وحدة بدون مسافات)').setRequired(true).setMaxLength(30)),

    shortcutRemoveCommand: new SlashCommandBuilder()
        .setName('shortcut-remove')
        .setDefaultMemberPermissions(DEFAULT_PERMS)
        .setDMPermission(false)
        .setDescription('حذف اختصار')
        .addStringOption(o => o.setName('word').setDescription('الكلمة المراد حذفها').setRequired(true).setMaxLength(30)),

    shortcutListCommand: new SlashCommandBuilder()
        .setName('shortcut-list')
        .setDefaultMemberPermissions(DEFAULT_PERMS)
        .setDMPermission(false)
        .setDescription('عرض كل الاختصارات المسجلة'),

    // ✅ يرجع true إذا الرسالة كانت اختصار (عشان index.js يوقف المعالجة)
    async handleMessage(message) {
        await ready;
        if (!message.guild || !message.content) return false;
        const g = load()[message.guild.id];
        if (!g) return false;

        const content = message.content.trim();
        const rawFirst = content.split(/\s+/)[0];
        const firstToken = rawFirst.toLowerCase();
        if (!hasOwn(g, firstToken)) return false;

        const actionKey = g[firstToken];
        const action = ACTIONS[actionKey];
        if (!action) return false;

        // ✅ صلاحيات من يكتب الاختصار
        const author = message.member;
        const allowed = Boolean(author && author.permissions.has(action.perm)); // الأدمن يمر تلقائياً
        if (!allowed) {
            message.react('❌').catch(() => {});
            return true;
        }

        const rest = content.slice(rawFirst.length).trim();
        const idRe = /<@!?(\d{17,20})>|\b(\d{17,20})\b/g;
        const ids = [...new Set([...rest.matchAll(idRe)].map(m => m[1] || m[2]))];
        const reasonText = rest.replace(idRe, '').replace(/\s+/g, ' ').trim();

        if (actionKey === 'clear') {
            return await runClear(message, ids, reasonText);
        }

        const guild = message.guild;
        const replyOpts = (text) => ({ content: text, allowedMentions: { parse: [], repliedUser: false } });

        if (ids.length === 0) {
            await message.reply(replyOpts(`❌ | اكتب الكلمة وبعدها المنشن:\n${usageFor(rawFirst, actionKey)}`));
            return true;
        }

        const reason = reasonText || 'بدون سبب';
        const auditReason = `${reason} | بواسطة ${message.author.username}`.slice(0, 400);
        const isOwnerOrAllowed = message.author.id === guild.ownerId; // بس المالك يتجاوز فحص الرتب

        const done = [];
        const failed = [];

        for (const id of ids) {
            if (id === message.author.id) { failed.push(`<@${id}> (نفسك)`); continue; }
            if (id === guild.ownerId) { failed.push(`<@${id}> (مالك السيرفر)`); continue; }
            if (id === message.client.user.id) { failed.push(`<@${id}> (البوت)`); continue; }

            const target = guild.members.cache.get(id) || await guild.members.fetch(id).catch(() => null);

            // فحص الرتب (البوت + صاحب الأمر)
            if (target) {
                if (!isOwnerOrAllowed && author && author.roles.highest.position <= target.roles.highest.position) {
                    failed.push(`<@${id}> (رتبته أعلى منك أو مساوية)`);
                    continue;
                }
            }

            try {
                if (actionKey === 'ban') {
                    if (target && !target.bannable) { failed.push(`<@${id}> (رتبته أعلى من البوت)`); continue; }
                    await guild.members.ban(id, { reason: auditReason });
                } else if (actionKey === 'kick') {
                    if (!target) { failed.push(`<@${id}> (مو بالسيرفر)`); continue; }
                    if (!target.kickable) { failed.push(`<@${id}> (رتبته أعلى من البوت)`); continue; }
                    await target.kick(auditReason);
                } else if (actionKey === 'timeout') {
                    if (!target) { failed.push(`<@${id}> (مو بالسيرفر)`); continue; }
                    if (!target.moderatable) { failed.push(`<@${id}> (رتبته أعلى من البوت)`); continue; }
                    await target.timeout(TIMEOUT_MS, auditReason);
                }
                done.push(`<@${id}>`);
            } catch (e) {
                failed.push(`<@${id}> (فشل: صلاحيات البوت)`);
            }
        }

        let text = '';
        if (done.length > 0) {
            text += `${action.emoji} | تم ${action.done}: ${done.join(' ')}\n📝 **السبب:** ${reason}`;
        }
        if (failed.length > 0) {
            text += `${text ? '\n' : ''}⚠️ | ما قدرت: ${failed.join('، ')}`;
        }
        await message.reply(replyOpts(text)).catch(() => {});
        return true;
    },

    // ✅ /shortcut-add : يسأل شنو الأمر عن طريق قائمة اختيار
    async handleAdd(interaction) {
        await ready;
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }

        const word = interaction.options.getString('word').trim().toLowerCase();
        if (!word || /\s/.test(word) || word === '__proto__') {
            await interaction.reply({ content: "❌ | الكلمة لازم تكون كلمة وحدة بدون مسافات.", ephemeral: true });
            return;
        }

        pendingShortcuts.set(interaction.user.id, { word, ts: Date.now() });

        const menu = new StringSelectMenuBuilder()
            .setCustomId('sc_select')
            .setPlaceholder('اختر الأمر...')
            .addOptions(Object.entries(ACTIONS).map(([value, a]) => ({
                label: a.label,
                value,
                emoji: a.emoji
            })));

        await interaction.reply({
            content: `🔧 | شنو تريد الكلمة \`${word}\` تسوي؟ اختر الأمر:`,
            components: [new ActionRowBuilder().addComponents(menu)],
            ephemeral: true
        });
    },

    // ✅ اختيار الأمر من القائمة
    async handleSelect(interaction) {
        await ready;
        if (!canManage(interaction)) {
            await interaction.update({ content: "❌ | ليس لديك صلاحية!", components: [] });
            return;
        }
        const pending = pendingShortcuts.get(interaction.user.id);
        if (!pending || Date.now() - pending.ts > 5 * 60 * 1000) {
            pendingShortcuts.delete(interaction.user.id);
            await interaction.update({ content: "❌ | انتهت المدة، اكتب /shortcut-add من جديد.", components: [] });
            return;
        }

        const actionKey = interaction.values[0];
        const action = ACTIONS[actionKey];
        if (!action) {
            await interaction.update({ content: "❌ | أمر غير معروف.", components: [] });
            return;
        }

        const data = load();
        if (!data[interaction.guildId]) data[interaction.guildId] = {};
        const existed = hasOwn(data[interaction.guildId], pending.word);
        data[interaction.guildId][pending.word] = actionKey;
        const saved = await save();
        pendingShortcuts.delete(interaction.user.id);

        await interaction.update({
            content: `✅ | ${existed ? 'تم تحديث' : 'تم ربط'} الكلمة \`${pending.word}\` بأمر **${action.label}**\nالاستخدام: ${usageFor(pending.word, actionKey)}` + (saved ? '' : SAVE_WARN),
            components: []
        });
    },

    async handleRemove(interaction) {
        await ready;
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const word = interaction.options.getString('word').trim().toLowerCase();
        const g = load()[interaction.guildId];

        if (g && hasOwn(g, word)) {
            delete g[word];
            const saved = await save();
            await interaction.reply({ content: `✅ | تم حذف الاختصار \`${word}\`` + (saved ? '' : SAVE_WARN), ephemeral: true });
            return;
        }
        await interaction.reply({ content: `❌ | ما في اختصار مسجل بالكلمة \`${word}\``, ephemeral: true });
    },

    async handleList(interaction) {
        await ready;
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const g = load()[interaction.guildId];
        const entries = g ? Object.entries(g) : [];
        if (entries.length === 0) {
            await interaction.reply({ content: "❌ | ما في اختصارات مسجلة.", ephemeral: true });
            return;
        }

        const lines = entries.map(([w, a], i) => {
            const act = ACTIONS[a];
            const head = `**${i + 1}.** \`${w}\` ← ${act ? `${act.emoji} ${act.label}` : a}`;
            return act ? `${head}\n   ↳ ${usageFor(w, a)}` : head;
        });

        let text = '';
        let shown = 0;
        for (const line of lines) {
            if ((text + line + '\n').length > 3500) break;
            text += line + '\n';
            shown++;
        }
        if (shown < lines.length) text += `…و ${lines.length - shown} كلمة أخرى`;

        const usage =
            "➕ **إضافة:** `/shortcut-add word:الكلمة` ثم اختر الأمر من القائمة\n" +
            "🗑️ **حذف:** `/shortcut-remove word:الكلمة`\n" +
            "📋 **عرض:** `/shortcut-list`\n" +
            "ℹ️ تكتب الكلمة بالشات مباشرة (بدون /) ويشتغل الأمر.";

        const emb = new EmbedBuilder()
            .setColor(EMBED_COLOR)
            .setTitle(`⚡ | الاختصارات (${entries.length})`)
            .setDescription(text.trim())
            .addFields({ name: "📖 طريقة الاستخدام", value: usage });
        await interaction.reply({ embeds: [emb], ephemeral: true });
    }
};
