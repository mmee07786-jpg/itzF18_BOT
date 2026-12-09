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
const SAVE_WARN = "\n⚠️ | تنبيه: ما قدرت أحفظ بالملف (الاستضافة ما تسمح بالكتابة)، والتعديل راح يضيع عند الريستارت.";
// 👁️ false = الأوامر تظهر بقائمة السلاش لكل الأعضاء (والتنفيذ يبقى للأدمن فقط بفحص canManage)
//    true  = تظهر للأدمن فقط (وتختفي عند أي شخص ما عنده Administrator أو إذا الإدارة غيّرت صلاحياتها من Integrations)
const ADMIN_ONLY_VISIBILITY = false;
const DEFAULT_PERMS = ADMIN_ONLY_VISIBILITY ? PermissionFlagsBits.Administrator : null;
const EMBED_COLOR = 0x8B0000;

// ⚙️ الصلاحيات: فقط اللي عنده صلاحية Administrator بالسيرفر (ما في يوزرات ثابتة)

// ───── تخزين سريع بالذاكرة ─────
let cache = null;
let lastSaveOk = true;

function readValid(file) {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('صيغة الملف غير صحيحة');
    return d;
}

// 📥 تحميل البيانات: الملف الأساسي ← النسخة الاحتياطية ← بداية جديدة
//    (الملف التالف ما ينمسح أبداً، ينحفظ منه نسخة .corrupt عشان تقدر ترجعه)
function load() {
    if (cache) return cache;
    for (const file of [DATA_FILE, BACKUP_FILE]) {
        if (!fs.existsSync(file)) continue;
        try {
            cache = readValid(file);
            if (file === BACKUP_FILE) {
                console.warn(`${TAG} الملف الأساسي تالف أو مفقود — تم الاسترجاع من النسخة الاحتياطية.`);
                save();
            }
            console.log(`${TAG} تم تحميل بيانات ${Object.keys(cache).length} سيرفر من ${DATA_FILE}`);
            return cache;
        } catch (e) {
            console.error(`${TAG} فشل قراءة ${file}: ${e.message}`);
            try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch (_) {}
        }
    }
    cache = {};
    console.log(`${TAG} ما لقيت بيانات قديمة، بداية جديدة (${DATA_FILE})`);
    return cache;
}

// 💾 حفظ آمن: نكتب بملف مؤقت ثم نبدّل (إذا انقطع البوت بنص الكتابة ما يتلف الملف) + نسخة احتياطية
function save() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        const tmp = DATA_FILE + '.tmp';
        const fd = fs.openSync(tmp, 'w');
        try {
            fs.writeSync(fd, JSON.stringify(load(), null, 4));
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, DATA_FILE);
        try { fs.copyFileSync(DATA_FILE, BACKUP_FILE); } catch (_) {}
        lastSaveOk = true;
    } catch (e) {
        lastSaveOk = false;
        console.error(`${TAG} فشل حفظ البيانات: ${e.message}`);
    }
    return lastSaveOk;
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
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const channel = interaction.options.getChannel('channel');
        const data = load();
        if (!data[interaction.guildId]) data[interaction.guildId] = {};
        data[interaction.guildId].channel_id = channel.id;
        const saved = save();

        await interaction.reply({ content: `✅ | تم تعيين روم ري بلاي إلى ${channel}\nأي أمر سلاش يستخدمه عضو من أي بوت بالسيرفر راح ينسجل هناك.` + (saved ? '' : SAVE_WARN), ephemeral: true });
    },

    async handleReplayOff(interaction) {
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const data = load();
        let saved = true;
        if (data[interaction.guildId]) {
            delete data[interaction.guildId].channel_id;
            saved = save();
        }
        await interaction.reply({ content: "✅ | تم إيقاف تسجيل الأوامر." + (saved ? '' : SAVE_WARN), ephemeral: true });
    }
};
