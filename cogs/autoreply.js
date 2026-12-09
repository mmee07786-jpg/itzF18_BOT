const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder } = require('discord.js');
const fs = require('fs');
const path = require('path');

// ═══════════════════════════════════════════════
//  💬 الرد التلقائي (AUTO REPLY)
//  كلمة معينة → البوت يرد بنص أو صورة/GIF
// ═══════════════════════════════════════════════

// 📁 مكان الحفظ: افتراضياً نفس المكان القديم. إذا استضافتك تمسح الملفات عند الريستارت،
//    حط متغير DATA_DIR يشير لمجلد دائم (Volume / Persistent Storage)
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..');
const DATA_FILE = path.join(DATA_DIR, 'autoreply_data.json');
const BACKUP_FILE = DATA_FILE + '.bak';
const TAG = '[autoreply]';
const SAVE_WARN = "\n⚠️ | تنبيه: ما قدرت أحفظ بالملف (الاستضافة ما تسمح بالكتابة)، والتعديل راح يضيع عند الريستارت.";
// 👁️ false = الأوامر تظهر بقائمة السلاش لكل الأعضاء (والتنفيذ يبقى للأدمن فقط بفحص canManage)
//    true  = تظهر للأدمن فقط (وتختفي عند أي شخص ما عنده Administrator أو إذا الإدارة غيّرت صلاحياتها من Integrations)
const ADMIN_ONLY_VISIBILITY = false;
const DEFAULT_PERMS = ADMIN_ONLY_VISIBILITY ? PermissionFlagsBits.Administrator : null;
const EMBED_COLOR = 0x8B0000;

// ⚙️ الصلاحيات: فقط اللي عنده صلاحية Administrator بالسيرفر (ما في يوزرات ثابتة)

// ───── تخزين سريع بالذاكرة (الرد فوري بدون قراءة ملف كل رسالة) ─────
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

function hasOwn(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
}

function canManage(interaction) {
    return Boolean(interaction.memberPermissions && interaction.memberPermissions.has(PermissionFlagsBits.Administrator));
}

// رابط صورة مباشر؟ (يتعرض كصورة داخل Embed) وإلا نرسله كرابط عادي وديسكورد يعرضه
const IMG_RE = /\.(png|jpe?g|gif|webp)(\?.*)?$/i;
function isDirectImage(url) {
    return IMG_RE.test(url) || /^https?:\/\/(cdn\.discordapp\.com|media\.discordapp\.net)\//i.test(url);
}

module.exports = {
    autoReplyAddCommand: new SlashCommandBuilder()
        .setName('autoreply-add')
        .setDefaultMemberPermissions(DEFAULT_PERMS)
        .setDMPermission(false)
        .setDescription('إضافة رد تلقائي على كلمة معينة')
        .addStringOption(o => o.setName('trigger').setDescription('الكلمة اللي لما تنكتب البوت يرد').setRequired(true).setMaxLength(100))
        .addStringOption(o => o.setName('type').setDescription('نوع الرد').setRequired(true)
            .addChoices(
                { name: 'نص (كلمة / جملة)', value: 'text' },
                { name: 'صورة أو GIF (رابط)', value: 'image' }
            ))
        .addStringOption(o => o.setName('reply').setDescription('النص، أو رابط الصورة/الـ GIF').setRequired(true).setMaxLength(2000))
        .addStringOption(o => o.setName('match').setDescription('طريقة المطابقة (الافتراضي: الرسالة = الكلمة تماماً)').setRequired(false)
            .addChoices(
                { name: 'الرسالة تساوي الكلمة تماماً', value: 'exact' },
                { name: 'الرسالة تحتوي الكلمة', value: 'contains' }
            )),

    autoReplyRemoveCommand: new SlashCommandBuilder()
        .setName('autoreply-remove')
        .setDefaultMemberPermissions(DEFAULT_PERMS)
        .setDMPermission(false)
        .setDescription('حذف رد تلقائي')
        .addStringOption(o => o.setName('trigger').setDescription('الكلمة المراد حذف ردها').setRequired(true).setMaxLength(100)),

    autoReplyListCommand: new SlashCommandBuilder()
        .setName('autoreply-list')
        .setDefaultMemberPermissions(DEFAULT_PERMS)
        .setDMPermission(false)
        .setDescription('عرض كل الردود التلقائية'),

    // ✅ يرجع true إذا تم الرد (عشان index.js يوقف المعالجة)
    async handleMessage(message) {
        if (!message.guild || !message.content) return false;
        const g = load()[message.guild.id];
        if (!g) return false;

        const content = message.content.trim().toLowerCase();
        if (!content) return false;

        let hit = hasOwn(g, content) ? g[content] : null;
        if (!hit) {
            for (const [k, v] of Object.entries(g)) {
                if (v.match === 'contains' && content.includes(k)) {
                    hit = v;
                    break;
                }
            }
        }
        if (!hit) return false;

        if (hit.type === 'image') {
            if (isDirectImage(hit.reply)) {
                const emb = new EmbedBuilder().setColor(EMBED_COLOR).setImage(hit.reply);
                await message.channel.send({ embeds: [emb] });
            } else {
                await message.channel.send({ content: hit.reply });
            }
        } else {
            await message.channel.send({ content: hit.reply, allowedMentions: { parse: [] } });
        }
        return true;
    },

    async handleAdd(interaction) {
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }

        const trigger = interaction.options.getString('trigger').trim();
        const type = interaction.options.getString('type');
        const reply = interaction.options.getString('reply').trim();
        const match = interaction.options.getString('match') || 'exact';
        const key = trigger.toLowerCase();

        if (!key || key === '__proto__') {
            await interaction.reply({ content: "❌ | كلمة غير صالحة.", ephemeral: true });
            return;
        }
        if (type === 'image' && !/^https?:\/\/\S+$/i.test(reply)) {
            await interaction.reply({ content: "❌ | للصورة/GIF لازم تحط رابط يبدأ بـ http أو https.", ephemeral: true });
            return;
        }

        const data = load();
        if (!data[interaction.guildId]) data[interaction.guildId] = {};
        const existed = hasOwn(data[interaction.guildId], key);
        data[interaction.guildId][key] = { type, reply, match };
        const saved = save();

        await interaction.reply({
            content: `✅ | ${existed ? 'تم تحديث' : 'تم إضافة'} الرد التلقائي:\n` +
                `**الكلمة:** \`${trigger}\`\n` +
                `**النوع:** ${type === 'image' ? 'صورة / GIF' : 'نص'}\n` +
                `**المطابقة:** ${match === 'contains' ? 'تحتوي الكلمة' : 'تساوي الكلمة تماماً'}` +
                (saved ? '' : SAVE_WARN),
            ephemeral: true
        });
    },

    async handleRemove(interaction) {
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const key = interaction.options.getString('trigger').trim().toLowerCase();
        const data = load();
        const g = data[interaction.guildId];

        if (g && hasOwn(g, key)) {
            delete g[key];
            const saved = save();
            await interaction.reply({ content: `✅ | تم حذف الرد التلقائي للكلمة \`${key}\`` + (saved ? '' : SAVE_WARN), ephemeral: true });
            return;
        }
        await interaction.reply({ content: `❌ | ما في رد تلقائي مسجل للكلمة \`${key}\``, ephemeral: true });
    },

    async handleList(interaction) {
        if (!canManage(interaction)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const g = load()[interaction.guildId];
        const entries = g ? Object.entries(g) : [];
        if (entries.length === 0) {
            await interaction.reply({ content: "❌ | ما في ردود تلقائية بالسيرفر.", ephemeral: true });
            return;
        }

        const lines = entries.map(([k, v], i) => {
            const preview = v.reply.length > 40 ? v.reply.slice(0, 40) + '…' : v.reply;
            return `**${i + 1}.** \`${k}\` ← ${v.type === 'image' ? '🖼️' : '💬'} ${preview} ${v.match === 'contains' ? '(تحتوي)' : '(تماماً)'}`;
        });

        // نقص الأسطر كاملة (بدون قص نص بنص السطر)
        let text = '';
        let shown = 0;
        for (const line of lines) {
            if ((text + line + '\n').length > 3500) break;
            text += line + '\n';
            shown++;
        }
        if (shown < lines.length) text += `…و ${lines.length - shown} كلمة أخرى`;

        const usage =
            "➕ **إضافة:** `/autoreply-add trigger:الكلمة type:نص/صورة reply:الرد match:تماماً/تحتوي`\n" +
            "🗑️ **حذف:** `/autoreply-remove trigger:الكلمة`\n" +
            "📋 **عرض:** `/autoreply-list`\n" +
            "ℹ️ *تماماً* = الرسالة لازم تساوي الكلمة، *تحتوي* = تكفي الكلمة داخل الرسالة.";

        const emb = new EmbedBuilder()
            .setColor(EMBED_COLOR)
            .setTitle(`💬 | الردود التلقائية (${entries.length})`)
            .setDescription(text.trim())
            .addFields({ name: "📖 طريقة الاستخدام", value: usage });
        await interaction.reply({ embeds: [emb], ephemeral: true });
    }
};
