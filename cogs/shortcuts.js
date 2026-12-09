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

const DATA_FILE = path.join(__dirname, '../shortcuts_data.json');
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
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false)
        .setDescription('إنشاء اختصار (كلمة) لأمر طرد / باند / تايم اوت / مسح')
        .addStringOption(o => o.setName('word').setDescription('الكلمة المختصرة (كلمة وحدة بدون مسافات)').setRequired(true).setMaxLength(30)),

    shortcutRemoveCommand: new SlashCommandBuilder()
        .setName('shortcut-remove')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false)
        .setDescription('حذف اختصار')
        .addStringOption(o => o.setName('word').setDescription('الكلمة المراد حذفها').setRequired(true).setMaxLength(30)),

    shortcutListCommand: new SlashCommandBuilder()
        .setName('shortcut-list')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
        .setDMPermission(false)
        .setDescription('عرض كل الاختصارات المسجلة'),

    // ✅ يرجع true إذا الرسالة كانت اختصار (عشان index.js يوقف المعالجة)
    async handleMessage(message) {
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
        save();
        pendingShortcuts.delete(interaction.user.id);

        await interaction.update({
            content: `✅ | ${existed ? 'تم تحديث' : 'تم ربط'} الكلمة \`${pending.word}\` بأمر **${action.label}**\nالاستخدام: ${usageFor(pending.word, actionKey)}`,
            components: []
        });
    },

    async handleRemove(interaction) {
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const word = interaction.options.getString('word').trim().toLowerCase();
        const g = load()[interaction.guildId];

        if (g && hasOwn(g, word)) {
            delete g[word];
            save();
            await interaction.reply({ content: `✅ | تم حذف الاختصار \`${word}\``, ephemeral: true });
            return;
        }
        await interaction.reply({ content: `❌ | ما في اختصار مسجل بالكلمة \`${word}\``, ephemeral: true });
    },

    async handleList(interaction) {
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
