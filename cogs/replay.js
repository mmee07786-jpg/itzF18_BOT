const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ChannelType } = require('discord.js');
const fs = require('fs');
const path = require('path');

// ═══════════════════════════════════════════════
//  🎬 ري بلاي (REPLAY) - تسجيل الأوامر المستخدمة من كل البوتات بالسيرفر
// ═══════════════════════════════════════════════

// 📁 مكان الحفظ: افتراضياً نفس المكان القديم. إذا استضافتك تمسح الملفات عند الريستارت،
//    حط متغير DATA_DIR يشير لمجلد دائم (Volume / Persistent Storage)
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..');
const DATA_FILE = path.join(DATA_DIR, 'replay_data.json');
const BACKUP_FILE = DATA_FILE + '.bak';
const TAG = '[replay]';
const SAVE_WARN = "\n⚠️ | تنبيه: ما قدرت أحفظ التعديل بشكل دائم، وراح يضيع عند الريستارت (شوف الكونسل).";
// 👁️ false = الأوامر تظهر بقائمة السلاش لكل الأعضاء (والتنفيذ يبقى للأدمن فقط بفحص canManage)
//    true  = تظهر للأدمن فقط (وتختفي عند أي شخص ما عنده Administrator أو إذا الإدارة غيّرت صلاحياتها من Integrations)
const ADMIN_ONLY_VISIBILITY = false;
const DEFAULT_PERMS = ADMIN_ONLY_VISIBILITY ? PermissionFlagsBits.Administrator : null;
const EMBED_COLOR = 0x8B0000;

// ⚙️ الصلاحيات: فقط اللي عنده صلاحية Administrator بالسيرفر (ما في يوزرات ثابتة)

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

function canManage(interaction) {
    return Boolean(interaction.memberPermissions && interaction.memberPermissions.has(PermissionFlagsBits.Administrator));
}

// ───── منع تسجيل نفس الأمر مرتين (رد مؤجل + رد متابعة) ─────
const seen = new Set();
function markSeen(id) {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > 500) seen.delete(seen.values().next().value);
    return true;
}

// ───── إرسال السجل ─────
async function sendLog(guild, info) {
    const gData = load()[guild.id];
    if (!gData || !gData.channel_id) return;

    const ch = guild.channels.cache.get(gData.channel_id) || await guild.channels.fetch(gData.channel_id).catch(() => null);
    if (!ch) return;

    const emb = new EmbedBuilder()
        .setColor(EMBED_COLOR)
        .setTitle("📜 | تسجيل استخدام أمر")
        .addFields(
            { name: "الأمر", value: `\`/${info.commandName}\``, inline: true },
            { name: "البوت", value: `<@${info.botId}>\n\`${info.botName}\``, inline: true },
            { name: "المستخدم", value: `<@${info.userId}>\n\`${info.userName}\` • \`${info.userId}\``, inline: false },
            { name: "الروم", value: `<#${info.channelId}>`, inline: true }
        )
        .setTimestamp();

    await ch.send({ embeds: [emb], allowedMentions: { parse: [] } }).catch(e => console.error("فشل إرسال سجل ري بلاي:", e.message));
}

// ✅ أوامر البوتات الثانية: نلقطها من رسالة الرد (message.interaction)
async function handleBotMessage(message) {
    await ready;
    if (!message.guild) return;
    if (message.author.id === message.client.user.id) return; // أوامر بوتنا تنسجل من logOwnCommand

    const inter = message.interaction;
    const meta = message.interactionMetadata;
    const src = inter || meta;
    if (!src || !src.id || !src.user) return;
    if (src.type !== undefined && src.type !== 2) return; // أوامر السلاش فقط (2 = ApplicationCommand)

    if (!load()[message.guild.id] || !load()[message.guild.id].channel_id) return;
    if (!markSeen(src.id)) return;

    await sendLog(message.guild, {
        commandName: (inter && inter.commandName) || 'unknown',
        userId: src.user.id,
        userName: src.user.username,
        botId: message.author.id,
        botName: message.author.username,
        channelId: message.channelId
    });
}

// ✅ أوامر بوتنا نفسه: من interactionCreate
async function logOwnCommand(interaction) {
    await ready;
    if (!interaction.guild || !interaction.isChatInputCommand()) return;
    if (!load()[interaction.guild.id] || !load()[interaction.guild.id].channel_id) return;
    if (!markSeen(interaction.id)) return;

    await sendLog(interaction.guild, {
        commandName: interaction.commandName,
        userId: interaction.user.id,
        userName: interaction.user.username,
        botId: interaction.client.user.id,
        botName: interaction.client.user.username,
        channelId: interaction.channelId
    });
}

module.exports = {
    setReplayChannelCommand: new SlashCommandBuilder()
        .setName('set-replay-channel')
        .setDefaultMemberPermissions(DEFAULT_PERMS)
        .setDMPermission(false)
        .setDescription('تحديد روم تسجيل الأوامر المستخدمة من كل البوتات (ري بلاي)')
        .addChannelOption(o => o.setName('channel').setDescription('روم التسجيلات').setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),

    replayOffCommand: new SlashCommandBuilder()
        .setName('replay-off')
        .setDefaultMemberPermissions(DEFAULT_PERMS)
        .setDMPermission(false)
        .setDescription('إيقاف تسجيل الأوامر (ري بلاي)'),

    handleBotMessage,
    logOwnCommand,

    async handleSetReplayChannel(interaction) {
        await ready;
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const channel = interaction.options.getChannel('channel');
        const data = load();
        if (!data[interaction.guildId]) data[interaction.guildId] = {};
        data[interaction.guildId].channel_id = channel.id;
        const saved = await save();

        await interaction.reply({ content: `✅ | تم تعيين روم ري بلاي إلى ${channel}\nأي أمر سلاش يستخدمه عضو من أي بوت بالسيرفر راح ينسجل هناك.` + (saved ? '' : SAVE_WARN), ephemeral: true });
    },

    async handleReplayOff(interaction) {
        await ready;
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const data = load();
        let saved = true;
        if (data[interaction.guildId]) {
            delete data[interaction.guildId].channel_id;
            saved = await save();
        }
        await interaction.reply({ content: "✅ | تم إيقاف تسجيل الأوامر." + (saved ? '' : SAVE_WARN), ephemeral: true });
    }
};
