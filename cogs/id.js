const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const fs = require('fs');
const path = require('path');

const RAID_FILE = path.join(__dirname, '../raid_data.json');
const ID_FILE = path.join(__dirname, '../id_data.json');
const DEFAULT_COLOR = 0xFFFFFF;

function readJson(file) {
    if (!fs.existsSync(file)) return {};
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        console.error(`Failed to read ${file}:`, e.message);
        return {};
    }
}

// messages: { guildId: { userId: count } } , colors: { userId: number }
const store = readJson(ID_FILE);
store.messages = store.messages || {};
store.colors = store.colors || {};
let dirty = false;

function save() {
    if (!dirty) return;
    try {
        fs.writeFileSync(ID_FILE, JSON.stringify(store, null, 4), 'utf8');
        dirty = false;
    } catch (e) {
        console.error('Failed to save id_data.json:', e.message);
    }
}
setInterval(save, 30 * 1000).unref();
process.on('exit', save);

function countMessage(message) {
    if (!message.guild || message.author.bot) return;
    const g = (store.messages[message.guild.id] ||= {});
    g[message.author.id] = (g[message.author.id] || 0) + 1;
    dirty = true;
}

// Called from raid_end.js: participants gain +1 streak, everyone else resets
function recordRaidStreak(gData, participants) {
    gData.member_streaks = gData.member_streaks || {};
    gData.best_streaks = gData.best_streaks || {};
    const joined = new Set(participants);
    for (const uid of Object.keys(gData.member_streaks)) {
        if (!joined.has(uid)) gData.member_streaks[uid] = 0;
    }
    for (const uid of joined) {
        const next = (gData.member_streaks[uid] || 0) + 1;
        gData.member_streaks[uid] = next;
        gData.best_streaks[uid] = Math.max(gData.best_streaks[uid] || 0, next);
    }
}

function getRank(stats, uid, blacklist = []) {
    const mine = stats[uid] || 0;
    if (mine <= 0 || blacklist.includes(uid)) return 'Unranked';
    const higher = Object.entries(stats).filter(([u, c]) => !blacklist.includes(u) && c > mine).length;
    return `#${higher + 1}`;
}

function getGlobalStats(raidData) {
    const total = {};
    for (const g of Object.values(raidData)) {
        const blacklist = g.blacklist || [];
        for (const [uid, count] of Object.entries(g.raider_stats || {})) {
            if (!blacklist.includes(uid)) total[uid] = (total[uid] || 0) + count;
        }
    }
    return total;
}

function parseColor(text) {
    const m = /^#?([0-9a-f]{6})$/i.exec((text || '').trim());
    return m ? parseInt(m[1], 16) : null;
}

function buildEmbed(guild, user, viewerId) {
    const raidData = readJson(RAID_FILE);
    const g = raidData[guild.id] || {};
    const uid = user.id;
    const blacklist = g.blacklist || [];
    const streaks = g.member_streaks || {};

    return new EmbedBuilder()
        .setColor(store.colors[uid] ?? DEFAULT_COLOR)
        .setTitle(`🪪 ${user.username}'s ID`)
        .setThumbnail(user.displayAvatarURL({ size: 256 }))
        .setDescription(`<@${uid}>\nUser ID: \`${uid}\``)
        .addFields(
            { name: '⚔️ Raids Joined', value: `${g.raider_stats?.[uid] || 0}`, inline: true },
            { name: '🔥 Raid Streak', value: `${streaks[uid] || 0}`, inline: true },
            { name: '🏅 Best Streak', value: `${g.best_streaks?.[uid] || 0}`, inline: true },
            { name: '💬 Messages', value: `${store.messages[guild.id]?.[uid] || 0}`, inline: true },
            { name: '🏆 Server Rank', value: getRank(g.raider_stats || {}, uid, blacklist), inline: true },
            { name: '🌍 Global Rank', value: getRank(getGlobalStats(raidData), uid), inline: true },
            { name: '📈 Streak Rank', value: getRank(streaks, uid, blacklist), inline: true },
            { name: '🎮 Roblox', value: g.roblox_users?.[uid] || '—', inline: true },
            { name: '📍 Country', value: g.member_countries?.[uid] || '—', inline: true }
        )
        .setFooter({ text: 'Tip: use the shortcut !id • Change color: !id color #FF0000' });
}

function setColor(uid, text) {
    if ((text || '').toLowerCase() === 'reset') {
        delete store.colors[uid];
    } else {
        const color = parseColor(text);
        if (color === null) return '❌ Invalid color code. Example: `#FF0000` (or `reset`).';
        store.colors[uid] = color;
    }
    dirty = true;
    save();
    return null;
}

const idCommand = new SlashCommandBuilder()
    .setName('id')
    .setDescription('Show your ID card or another member\'s')
    .setDMPermission(false)
    .addUserOption(o => o.setName('member').setDescription('Member').setRequired(false))
    .addStringOption(o => o.setName('color').setDescription('Your card color, e.g. #FF0000 or reset').setRequired(false));

async function handleSlash(interaction) {
    const color = interaction.options.getString('color');
    if (color) {
        const error = setColor(interaction.user.id, color);
        if (error) return interaction.reply({ content: error, ephemeral: true });
    }
    const user = interaction.options.getUser('member') || interaction.user;
    await interaction.reply({ embeds: [buildEmbed(interaction.guild, user)] });
}

async function handleMessage(message) {
    const args = message.content.trim().split(/\s+/).slice(1);
    if (args[0]?.toLowerCase() === 'color') {
        const error = setColor(message.author.id, args[1]);
        if (error) return message.reply(error);
        return message.reply({ embeds: [buildEmbed(message.guild, message.author)] });
    }
    let user = message.author;
    if (args[0]) {
        const m = /^(?:<@!?(\d+)>|(\d{17,20}))$/.exec(args[0]);
        user = m ? await message.client.users.fetch(m[1] || m[2]).catch(() => null) : null;
        if (!user) return message.reply('❌ Member not found. Usage: `!id @member`');
    }
    await message.reply({ embeds: [buildEmbed(message.guild, user)], allowedMentions: { repliedUser: false } });
}

module.exports = { idCommand, handleSlash, handleMessage, countMessage, recordRaidStreak };
