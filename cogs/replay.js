const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ChannelType } = require('discord.js');
const fs = require('fs');
const path = require('path');

// ═══════════════════════════════════════════════
//  🎬 ري بلاي (REPLAY) - تسجيل الأوامر المستخدمة من كل البوتات بالسيرفر
// ═══════════════════════════════════════════════

const DATA_FILE = path.join(__dirname, '../replay_data.json');
const EMBED_COLOR = 0x8B0000;

// ⚙️ الصلاحيات: فقط اللي عنده صلاحية Administrator بالسيرفر (ما في يوزرات ثابتة)

// ───── تخزين سريع بالذاكرة ─────
let cache = null;
function load() {
    if (cache) return cache;
    try {
        cache = fs.existsSync(DATA_FILE) ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) : {};
    } catch (e) {
        cache = {};
    }
    return cache;
}
function save() {
    fs.writeFileSync(DATA_FILE, JSON.stringify(load(), null, 4), 'utf8');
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
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false)
        .setDescription('تحديد روم تسجيل الأوامر المستخدمة من كل البوتات (ري بلاي)')
        .addChannelOption(o => o.setName('channel').setDescription('روم التسجيلات').setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),

    replayOffCommand: new SlashCommandBuilder()
        .setName('replay-off')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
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
        save();

        await interaction.reply({ content: `✅ | تم تعيين روم ري بلاي إلى ${channel}\nأي أمر سلاش يستخدمه عضو من أي بوت بالسيرفر راح ينسجل هناك.`, ephemeral: true });
    },

    async handleReplayOff(interaction) {
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const data = load();
        if (data[interaction.guildId]) {
            delete data[interaction.guildId].channel_id;
            save();
        }
        await interaction.reply({ content: "✅ | تم إيقاف تسجيل الأوامر.", ephemeral: true });
    }
};
