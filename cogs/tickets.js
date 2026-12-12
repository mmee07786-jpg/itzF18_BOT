// =====================================================================
//  cogs/tickets.js  —  نظام التذاكر المتقدم (أمر واحد: /تكت)
// =====================================================================
const {
    SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
    ChannelType, ModalBuilder, TextInputBuilder, TextInputStyle, StringSelectMenuBuilder,
    ChannelSelectMenuBuilder, UserSelectMenuBuilder, AttachmentBuilder, SnowflakeUtil
} = require('discord.js');
const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, '../ticket_system.json');
const BRAND = 0x5865F2;

// ───────────────────────── التخزين ─────────────────────────
let DB = null;
function db() {
    if (DB) return DB;
    try { DB = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) { DB = { guilds: {} }; }
    if (!DB.guilds) DB.guilds = {};
    return DB;
}
function save() {
    try {
        const tmp = DATA_FILE + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(db(), null, 2), 'utf8');
        fs.renameSync(tmp, DATA_FILE);
    } catch (e) { console.error('[tickets] فشل الحفظ:', e.message); }
}
const DEFAULT_SETTINGS = {
    logChannelId: null,
    maxPerUser: 1,
    inactivityMinutes: 60,
    allowUserClose: true,
    transcriptDM: true,
    rating: true
};
function G(guildId) {
    const d = db();
    if (!d.guilds[guildId]) d.guilds[guildId] = { counter: 0, panels: {}, tickets: {}, settings: {} };
    const g = d.guilds[guildId];
    g.panels = g.panels || {};
    g.tickets = g.tickets || {};
    g.settings = Object.assign({}, DEFAULT_SETTINGS, g.settings || {});
    return g;
}

// ───────────────────────── أدوات عامة ─────────────────────────
const HEX_RE = /^#?([0-9a-f]{6})$/i;
const isUrl = s => typeof s === 'string' && /^https?:\/\/\S+$/i.test(s);
const parseColor = s => { const m = HEX_RE.exec(String(s || '').trim()); return m ? parseInt(m[1], 16) : BRAND; };
const normHex = s => '#' + HEX_RE.exec(s.trim())[1].toUpperCase();
const short = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const fill = (str, vars) => String(str || '').replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] !== undefined ? vars[k] : m));
const row = (...c) => new ActionRowBuilder().addComponents(...c);
function mkBtn(id, label, style, emoji, disabled) {
    const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
    if (emoji) b.setEmoji(emoji);
    if (disabled) b.setDisabled(true);
    return b;
}
function uid(existing) {
    let id;
    do { id = Math.random().toString(36).slice(2, 8); } while (existing && existing[id]);
    return id;
}
function cleanEmoji(s) {
    s = (s || '').trim();
    if (!s) return '';
    if (/^<a?:\w+:\d+>$/.test(s)) return s;
    if (/\p{Extended_Pictographic}/u.test(s) && [...s].length <= 8) return s;
    return null;
}
function fmtMinutes(m) { return (m >= 60 && m % 60 === 0) ? `${m / 60} ساعة` : `${m} دقيقة`; }
function fmtDuration(ms) {
    const m = Math.max(1, Math.round(ms / 60000));
    const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    return [d && `${d} يوم`, h && `${h} ساعة`, mm && `${mm} دقيقة`].filter(Boolean).join(' و ') || 'أقل من دقيقة';
}
function isAdmin(i) { return !!(i.memberPermissions && i.memberPermissions.has(PermissionFlagsBits.Administrator)); }
function isStaff(member, t) {
    if (!member) return false;
    if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
    return (t.roles || []).some(r => member.roles.cache.has(r));
}
function parseRoleIds(guild, text) {
    const ids = [...new Set(String(text || '').match(/\d{17,20}/g) || [])];
    const valid = ids.filter(id => id !== guild.id && guild.roles.cache.has(id)).slice(0, 15);
    return { valid, invalid: ids.filter(id => !valid.includes(id)) };
}

const COLORS = {
    gray:  { label: 'رمادي',  style: ButtonStyle.Secondary, emoji: '⬜' },
    blue:  { label: 'أزرق',   style: ButtonStyle.Primary,   emoji: '🟦' },
    green: { label: 'أخضر',   style: ButtonStyle.Success,   emoji: '🟩' },
    red:   { label: 'أحمر',   style: ButtonStyle.Danger,    emoji: '🟥' }
};
function parseColorName(s) {
    const map = { 'رمادي': 'gray', gray: 'gray', grey: 'gray', 'أزرق': 'blue', 'ازرق': 'blue', blue: 'blue',
        'أخضر': 'green', 'اخضر': 'green', green: 'green', 'أحمر': 'red', 'احمر': 'red', red: 'red' };
    return map[String(s || '').trim().toLowerCase()] || 'gray';
}

// ───────────────────────── القوالب الافتراضية ─────────────────────────
function newPanel(name, existing) {
    return {
        id: uid(existing), name,
        mode: 'buttons', placeholder: '🎫 اختر نوع التذكرة...',
        channelId: null, categoryId: null, messageId: null, messageChannelId: null,
        outer: { title: '🎫 | مركز التذاكر', description: 'اضغط على أحد الأزرار بالأسفل لفتح تذكرة، وفريق الإدارة راح يرد عليك بأقرب وقت.', color: '#5865F2', image: '', thumbnail: '' },
        welcome: { title: '🎫 | تذكرة {button}', description: 'أهلاً بيك {user}!\nاشرح طلبك بالتفصيل وفريق الإدارة راح يرد عليك بأقرب وقت.', color: '#5865F2', image: '', thumbnail: '' },
        roles: [],
        buttons: {}
    };
}
function newButton(panel, label, emoji, color) {
    return { id: uid(panel.buttons), label, emoji: emoji || '', color: color || 'gray', description: '', welcome: null, roles: [] };
}
const effWelcome = (panel, b) => (b && b.welcome) ? b.welcome : panel.welcome;
const effRoles = (panel, b) => (b && b.roles && b.roles.length) ? b.roles : panel.roles;
const unitOf = p => (p && p.mode === 'menu') ? 'خيار' : 'زر';
function emojiObj(e) {
    const m = /^<(a?):(\w+):(\d+)>$/.exec(e || '');
    return m ? { animated: !!m[1], name: m[2], id: m[3] } : { name: e };
}

// ───────────────────────── بناء الرسائل ─────────────────────────
function buildEmbed(cfg, vars) {
    const e = new EmbedBuilder().setColor(parseColor(cfg.color));
    if (cfg.title) e.setTitle(short(fill(cfg.title, vars), 256));
    if (cfg.description) e.setDescription(short(fill(cfg.description, vars), 4000));
    if (isUrl(cfg.image)) e.setImage(cfg.image);
    if (isUrl(cfg.thumbnail)) e.setThumbnail(cfg.thumbnail);
    if (!cfg.title && !cfg.description && !isUrl(cfg.image) && !isUrl(cfg.thumbnail)) e.setDescription('\u200b');
    return e;
}
function panelButtonRows(panel) {
    const btns = Object.values(panel.buttons).map(b => {
        const bb = new ButtonBuilder()
            .setCustomId(`tk_open:${panel.id}:${b.id}`)
            .setLabel(short(b.label, 80))
            .setStyle((COLORS[b.color] || COLORS.gray).style);
        if (b.emoji) { try { bb.setEmoji(b.emoji); } catch (e) {} }
        return bb;
    });
    const rows = [];
    for (let i = 0; i < btns.length; i += 5) rows.push(row(...btns.slice(i, i + 5)));
    return rows;
}
function panelComponents(panel) {
    if (panel.mode === 'menu') {
        const opts = Object.values(panel.buttons).slice(0, 25).map(b => {
            const o = { label: short(b.label, 100), value: b.id };
            if (b.description) o.description = short(b.description, 100);
            if (b.emoji) o.emoji = emojiObj(b.emoji);
            return o;
        });
        return [row(new StringSelectMenuBuilder()
            .setCustomId(`tk_menu:${panel.id}`)
            .setPlaceholder(short(panel.placeholder || 'اختر نوع التذكرة...', 150))
            .setMinValues(1).setMaxValues(1)
            .addOptions(opts))];
    }
    return panelButtonRows(panel);
}
function buildPanelMessage(guild, panel) {
    const embed = buildEmbed(panel.outer, { server: guild.name })
        .setFooter({ text: guild.name, iconURL: guild.iconURL() || undefined });
    return { embeds: [embed], components: panelComponents(panel) };
}
function controlsRow(claimedName, disabled) {
    return row(
        mkBtn('tk_t:claim', claimedName ? `مستلمة: ${short(claimedName, 40)}` : 'استلام التذكرة', claimedName ? ButtonStyle.Primary : ButtonStyle.Success, '🙋', disabled),
        mkBtn('tk_t:close', 'إغلاق', ButtonStyle.Danger, '🔒', disabled),
        mkBtn('tk_t:add', 'إضافة عضو', ButtonStyle.Secondary, '➕', disabled),
        mkBtn('tk_t:remove', 'إزالة عضو', ButtonStyle.Secondary, '➖', disabled),
        mkBtn('tk_t:rename', 'تغيير الاسم', ButtonStyle.Secondary, '✏️', disabled)
    );
}
function buildWelcome(guild, panel, b, user, number, settings) {
    const w = effWelcome(panel, b);
    const roles = effRoles(panel, b).filter(r => guild.roles.cache.has(r));
    const vars = { user: `<@${user.id}>`, username: user.username, server: guild.name, ticket: `#${number}`, button: b.label };
    let footer = `Ticket #${number} • ${b.label}`;
    if (settings.inactivityMinutes) footer += ` • يقفل تلقائياً بعد ${fmtMinutes(settings.inactivityMinutes)} بدون نشاط`;
    const embed = buildEmbed(w, vars).setFooter({ text: short(footer, 2000), iconURL: user.displayAvatarURL() });
    const content = [`<@${user.id}>`, ...roles.map(r => `<@&${r}>`)].join(' ');
    return { content, embeds: [embed], allowedMentions: { users: [user.id], roles }, roles };
}

// ───────────────────────── نوافذ (Modals) ─────────────────────────
function makeModal(customId, title, fields) {
    const m = new ModalBuilder().setCustomId(customId).setTitle(short(title, 45));
    for (const f of fields) {
        const t = new TextInputBuilder()
            .setCustomId(f.id)
            .setLabel(short(f.label, 45))
            .setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
            .setRequired(!!f.required);
        if (f.placeholder) t.setPlaceholder(short(f.placeholder, 100));
        if (f.max) t.setMaxLength(f.max);
        if (f.value) t.setValue(short(f.value, f.max || 4000));
        m.addComponents(row(t));
    }
    return m;
}
function embedFields(cfg, isWelcome) {
    return [
        { id: 'title', label: 'العنوان', value: cfg.title, max: 256 },
        { id: 'description', label: 'المحتوى', long: true, value: cfg.description, max: 4000,
          placeholder: isWelcome ? 'المتغيرات: {user} {username} {server} {ticket} {button}' : 'نص الرسالة...' },
        { id: 'color', label: 'لون الإطار (HEX مثل #5865F2)', value: cfg.color, max: 7 },
        { id: 'image', label: 'رابط الصورة الكبيرة (اختياري)', value: cfg.image, max: 1000 },
        { id: 'thumbnail', label: 'رابط الصورة المصغرة فوق (اختياري)', value: cfg.thumbnail, max: 1000 }
    ];
}
function readEmbed(get) {
    const cfg = { title: get('title'), description: get('description'), color: get('color'), image: get('image'), thumbnail: get('thumbnail') };
    if (cfg.color && !HEX_RE.test(cfg.color)) return { err: 'اللون لازم يكون بصيغة HEX مثل #5865F2' };
    if (cfg.image && !isUrl(cfg.image)) return { err: 'رابط الصورة غير صالح (لازم يبدأ بـ https://)' };
    if (cfg.thumbnail && !isUrl(cfg.thumbnail)) return { err: 'رابط الصورة المصغرة غير صالح (لازم يبدأ بـ https://)' };
    cfg.color = cfg.color ? normHex(cfg.color) : '#5865F2';
    return { cfg };
}
function respond(i, payload) {
    if (typeof i.isFromMessage === 'function' && i.isFromMessage()) return i.update(payload);
    return i.reply(Object.assign({ ephemeral: true }, payload));
}

// ───────────────────────── واجهات لوحة التحكم ─────────────────────────
function withNotice(embed, notice) { if (notice) embed.setFooter({ text: short(notice, 2000) }); return embed; }

function mainPayload(guild, notice) {
    const g = G(guild.id);
    const embed = new EmbedBuilder().setColor(BRAND).setTitle('🎫 | لوحة تحكم نظام التذاكر')
        .setDescription([
            'كل شي يتم من هنا بأمر واحد فقط `/تكت` — والرسالة هذي تطلع لك لوحدك.',
            '',
            '➕ **إنشاء تكت جديد** — تسوي لوحة تذاكر جديدة: تحدد الروم، الرسالة الخارجية، الأزرار (تقديم، استفسار...)، الرسالة الترحيبية لكل زر، والمنشنات.',
            '📋 **التكتات المضافة** — تشوف كل التكتات اللي ضايفها وأي روم منشورة بيه، وتعدل عليها بأي وقت (المنشنات، الرسائل، الأزرار، الألوان، الحذف...).',
            '⚙️ **الإعدادات العامة** — روم السجلات، عدد التذاكر لكل عضو، الإغلاق التلقائي، نسخة المحادثة، التقييم.'
        ].join('\n'))
        .addFields(
            { name: '✨ مميزات النظام', value: [
                '• أكثر من لوحة تذاكر، وكل لوحة بروم وأزرار مختلفة',
                '• رسالة ترحيبية + منشنات خاصة بكل زر',
                '• صورة كبيرة + صورة مصغرة للرسالة الخارجية والترحيبية',
                '• 🙋 استلام التذكرة • ➕➖ إضافة/إزالة أعضاء • ✏️ تغيير الاسم',
                '• 🔒 الإغلاق بسبب + سجل HTML كامل للمحادثة بروم السجلات',
                '• ⭐ تقييم الدعم بالخاص بعد الإغلاق',
                '• ⏰ إغلاق تلقائي عند عدم النشاط'
            ].join('\n') },
            { name: '🧩 المتغيرات بالرسالة الترحيبية', value: '`{user}` منشن العضو • `{username}` اسمه • `{server}` السيرفر • `{ticket}` رقم التذكرة • `{button}` اسم الزر' },
            { name: '📊 حالياً', value: `**${Object.keys(g.panels).length}** تكت • **${Object.keys(g.tickets).length}** تذكرة مفتوحة` }
        );
    withNotice(embed, notice);
    return {
        embeds: [embed],
        components: [row(
            mkBtn('tk_main:new', 'إنشاء تكت جديد', ButtonStyle.Success, '➕'),
            mkBtn('tk_main:list', 'التكتات المضافة', ButtonStyle.Primary, '📋'),
            mkBtn('tk_main:settings', 'الإعدادات العامة', ButtonStyle.Secondary, '⚙️')
        )]
    };
}

function listPayload(guild, notice) {
    const g = G(guild.id);
    const panels = Object.values(g.panels);
    const embed = new EmbedBuilder().setColor(BRAND).setTitle('📋 | التكتات المضافة');
    if (!panels.length) {
        embed.setDescription('ما عندك أي تكت لحد الآن. ارجع واضغط **➕ إنشاء تكت جديد**.');
    } else {
        embed.setDescription(short(panels.map((p, n) =>
            `**${n + 1}. ${p.name}**\n📍 ${p.channelId ? `<#${p.channelId}>` : 'غير محدد'} • 🔘 ${Object.keys(p.buttons).length} أزرار • ${p.messageId ? '✅ منشور' : '⏳ غير منشور'}`
        ).join('\n\n'), 4000));
    }
    withNotice(embed, notice);
    const rows = [];
    if (panels.length) {
        rows.push(row(new StringSelectMenuBuilder().setCustomId('tk_sel:panel').setPlaceholder('اختر تكت لتعديله...')
            .addOptions(panels.slice(0, 25).map(p => {
                const ch = p.channelId && guild.channels.cache.get(p.channelId);
                return { label: short(p.name, 100), value: p.id,
                    description: short(`${ch ? '#' + ch.name : 'بدون روم'} • ${Object.keys(p.buttons).length} أزرار • ${p.messageId ? 'منشور' : 'غير منشور'}`, 100) };
            }))));
    }
    rows.push(row(mkBtn('tk_main:home', 'رجوع', ButtonStyle.Secondary, '⬅️')));
    return { embeds: [embed], components: rows };
}

function settingsPayload(guild, notice) {
    const s = G(guild.id).settings;
    const on = v => v ? '✅ شغّال' : '❌ مطفي';
    const embed = new EmbedBuilder().setColor(BRAND).setTitle('⚙️ | الإعدادات العامة للتذاكر')
        .setDescription([
            `📜 **روم السجلات:** ${s.logChannelId ? `<#${s.logChannelId}>` : 'غير محدد'}`,
            '↳ تنرسل بيه سجلات الفتح والإغلاق ونسخة المحادثة (HTML) والتقييمات.',
            '',
            `🔢 **الحد الأقصى للتذاكر المفتوحة لكل عضو بكل تكت:** ${s.maxPerUser}`,
            `⏰ **الإغلاق التلقائي عند عدم النشاط:** ${s.inactivityMinutes ? fmtMinutes(s.inactivityMinutes) : '❌ مطفي'}`,
            '',
            `🔒 **العضو يكدر يقفل تذكرته:** ${on(s.allowUserClose)}`,
            `📩 **إرسال نسخة المحادثة للعضو بالخاص:** ${on(s.transcriptDM)}`,
            `⭐ **التقييم بعد الإغلاق (يحتاج روم سجلات):** ${on(s.rating)}`
        ].join('\n'));
    withNotice(embed, notice);
    const tg = (k, label) => mkBtn(`tk_set:toggle:${k}`, label, s[k] ? ButtonStyle.Success : ButtonStyle.Danger, s[k] ? '✅' : '❌');
    return {
        embeds: [embed],
        components: [
            row(mkBtn('tk_set:log', 'روم السجلات', ButtonStyle.Primary, '📜'),
                mkBtn('tk_set:limits', 'الحدود والإغلاق التلقائي', ButtonStyle.Primary, '🔢'),
                mkBtn('tk_main:home', 'رجوع', ButtonStyle.Secondary, '⬅️')),
            row(tg('allowUserClose', 'العضو يقفل'), tg('transcriptDM', 'نسخة بالخاص'), tg('rating', 'التقييم'))
        ]
    };
}

function panelPayload(guild, panel, notice) {
    const menu = panel.mode === 'menu';
    const u = unitOf(panel);
    const roles = panel.roles.length ? panel.roles.map(r => `<@&${r}>`).join(' ') : 'لا يوجد';
    const btnList = Object.values(panel.buttons).map(b => `${b.emoji || '▫️'} **${b.label}**${menu ? (b.description ? ' — ' + short(b.description, 40) : '') : ' ' + (COLORS[b.color] || COLORS.gray).emoji}${b.welcome ? ' 👋' : ''}${b.roles.length ? ' 🔔' : ''}`).join('\n');
    const embed = new EmbedBuilder().setColor(parseColor(panel.outer.color)).setTitle(`🛠️ | تعديل التكت: ${panel.name}`)
        .setDescription([
            '📍 **الروم** — الروم اللي تنرسل بيه لوحة التذاكر.',
            '📂 **الكاتجري** — القسم اللي تنفتح بيه قنوات التذاكر.',
            '🏷️ **الاسم** — اسم التكت (يظهر لك بالقوائم بس).',
            '📝 **الرسالة الخارجية** — عنوان/نص/لون/صورة/مصغرة لرسالة اللوحة.',
            '👋 **الترحيبية** — الرسالة الافتراضية داخل التذكرة (+ صور).',
            '🔔 **المنشنات** — ايديات الرتب اللي يمنشنها البوت وتشوف التذكرة (يمنشن فاتح التذكرة دايماً).',
            '🖼️ **نمط العرض** — تبدّل بين 🔘 أزرار و 📋 قائمة منسدلة (Dropdown) يختار منها العضو نوع التذكرة.',
            '💬 **نص القائمة** — النص اللي يظهر على القائمة قبل الاختيار (نمط القائمة فقط).',
            `➕ **إضافة ${u}** — ${u} جديد (تقديم، استفسار، شكوى...) برسالة ترحيبية ومنشنات خاصة فيه.`,
            `${menu ? '📋' : '🔘'} **${menu ? 'الخيارات' : 'الأزرار'}** — تعدل أي ${u}: الاسم${menu ? ' والوصف' : ' واللون'}، الرسالة، المنشنات، الحذف.`,
            '👁️ **معاينة** — تشوف شكل رسالة الترحيب • 📤 **نشر/تحديث** — تنشر اللوحة أو تحدثها.'
        ].join('\n'))
        .addFields(
            { name: '📍 الروم', value: panel.channelId ? `<#${panel.channelId}>` : 'غير محدد', inline: true },
            { name: '📂 الكاتجري', value: panel.categoryId ? `<#${panel.categoryId}>` : 'بدون', inline: true },
            { name: '📤 الحالة', value: panel.messageId ? `✅ [منشور](https://discord.com/channels/${guild.id}/${panel.messageChannelId}/${panel.messageId})` : '⏳ غير منشور', inline: true },
            { name: '🔔 المنشنات الافتراضية', value: short(roles, 1000) },
            { name: '🖼️ نمط العرض', value: menu ? `📋 قائمة منسدلة — «${short(panel.placeholder || 'اختر نوع التذكرة...', 80)}»` : '🔘 أزرار' },
            { name: `${menu ? '📋 الخيارات' : '🔘 الأزرار'} (${Object.keys(panel.buttons).length}/25)`, value: short(btnList || `ما فيه ${menu ? 'خيارات' : 'أزرار'} — اضغط ➕ إضافة ${u}`, 1000) }
        );
    withNotice(embed, notice);
    return {
        embeds: [embed],
        components: [
            row(mkBtn(`tk_p:room:${panel.id}`, 'الروم', ButtonStyle.Primary, '📍'),
                mkBtn(`tk_p:cat:${panel.id}`, 'الكاتجري', ButtonStyle.Secondary, '📂'),
                mkBtn(`tk_p:name:${panel.id}`, 'الاسم', ButtonStyle.Secondary, '🏷️'),
                mkBtn(`tk_p:outer:${panel.id}`, 'الرسالة الخارجية', ButtonStyle.Primary, '📝'),
                mkBtn(`tk_p:publish:${panel.id}`, 'نشر/تحديث', ButtonStyle.Success, '📤')),
            row(mkBtn(`tk_p:welcome:${panel.id}`, 'الترحيبية', ButtonStyle.Primary, '👋'),
                mkBtn(`tk_p:roles:${panel.id}`, 'المنشنات', ButtonStyle.Primary, '🔔'),
                mkBtn(`tk_p:preview:${panel.id}`, 'معاينة', ButtonStyle.Secondary, '👁️'),
                mkBtn(`tk_p:addbtn:${panel.id}`, `إضافة ${u}`, ButtonStyle.Success, '➕'),
                mkBtn(`tk_p:btns:${panel.id}`, menu ? 'الخيارات' : 'الأزرار', ButtonStyle.Secondary, menu ? '📋' : '🔘')),
            row(mkBtn(`tk_p:mode:${panel.id}`, menu ? 'النمط: قائمة منسدلة' : 'النمط: أزرار', ButtonStyle.Primary, menu ? '📋' : '🔘'),
                ...(menu ? [mkBtn(`tk_p:ph:${panel.id}`, 'نص القائمة', ButtonStyle.Secondary, '💬')] : []),
                mkBtn(`tk_p:del:${panel.id}`, 'حذف التكت', ButtonStyle.Danger, '🗑️'),
                mkBtn('tk_main:list', 'رجوع', ButtonStyle.Secondary, '⬅️'))
        ]
    };
}

function buttonsListPayload(panel, notice) {
    const menu = panel.mode === 'menu';
    const u = unitOf(panel);
    const list = Object.values(panel.buttons);
    const embed = new EmbedBuilder().setColor(BRAND).setTitle(`${menu ? '📋 | خيارات' : '🔘 | أزرار'} التكت: ${panel.name}`)
        .setDescription(list.length
            ? short(list.map((b, n) => `**${n + 1}.** ${b.emoji || '▫️'} **${b.label}**${menu ? (b.description ? ' — ' + short(b.description, 60) : '') : ' ' + (COLORS[b.color] || COLORS.gray).emoji}`).join('\n'), 3800) + `\n\nاختر ${u} من القائمة لتعديله.`
            : `ما فيه ${menu ? 'خيارات' : 'أزرار'} بعد. اضغط ➕ إضافة ${u}.`);
    withNotice(embed, notice);
    const rows = [];
    if (list.length) {
        rows.push(row(new StringSelectMenuBuilder().setCustomId(`tk_sel:btn:${panel.id}`).setPlaceholder(`اختر ${u} لتعديله...`)
            .addOptions(list.slice(0, 25).map(b => {
                const bits = [menu ? b.description : (COLORS[b.color] || COLORS.gray).label];
                if (b.welcome) bits.push('ترحيبية خاصة');
                if (b.roles.length) bits.push('منشنات خاصة');
                const o = { label: short(b.label, 100), value: b.id, description: short(bits.filter(Boolean).join(' • ') || '—', 100) };
                if (b.emoji) o.emoji = emojiObj(b.emoji);
                return o;
            }))));
    }
    rows.push(row(mkBtn(`tk_p:addbtn:${panel.id}`, `إضافة ${u}`, ButtonStyle.Success, '➕'),
        mkBtn('tk_p:open', 'رجوع للتكت', ButtonStyle.Secondary, '⬅️').setCustomId(`tk_p:open:${panel.id}`)));
    return { embeds: [embed], components: rows };
}

function buttonPayload(panel, b, notice) {
    const menu = panel.mode === 'menu';
    const u = unitOf(panel);
    const w = b.welcome;
    const roles = b.roles.length ? b.roles.map(r => `<@&${r}>`).join(' ') : (panel.roles.length ? `↩️ الافتراضية: ${panel.roles.map(r => `<@&${r}>`).join(' ')}` : 'لا يوجد');
    const lines = [`✏️ **الاسم** — اسم ${u}${menu ? ' ووصفه' : ''} والإيموجي.`];
    if (!menu) lines.push('🎨 **اللون** — لون الزر (أزرق/رمادي/أخضر/أحمر).');
    lines.push(
        `👋 **الترحيبية** — رسالة ترحيب خاصة بهذا ${u} (+ صورة كبيرة ومصغرة).`,
        `🔔 **المنشنات** — رتب خاصة بهذا ${u} بدل الافتراضية.`,
        '👁️ **معاينة** — تشوف شكل الرسالة الترحيبية.',
        '🔄 **افتراضي** — يرجّع الترحيبية والمنشنات للإعدادات الافتراضية للتكت.');
    const first = menu
        ? `${b.emoji || '▫️'} ${b.label}${b.description ? `\n${b.description}` : '\n*بدون وصف*'}`
        : `${b.emoji || '▫️'} ${b.label} • ${(COLORS[b.color] || COLORS.gray).emoji} ${(COLORS[b.color] || COLORS.gray).label}`;
    const embed = new EmbedBuilder().setColor(BRAND).setTitle(`🔧 | تعديل ${u}: ${b.label}`)
        .setDescription(lines.join('\n'))
        .addFields(
            { name: menu ? '📋 الخيار' : '🏷️ الزر', value: short(first, 1000), inline: false },
            { name: '👋 الرسالة الترحيبية', value: w ? short(`**${w.title || '—'}**\n${w.description || ''}${w.image ? '\n🖼️ صورة' : ''}${w.thumbnail ? ' • 🔲 مصغرة' : ''}`, 1000) : '↩️ تستخدم الترحيبية الافتراضية للتكت' },
            { name: '🔔 المنشنات', value: short(roles, 1000) }
        );
    withNotice(embed, notice);
    const r1 = [mkBtn(`tk_b:name:${panel.id}:${b.id}`, 'الاسم', ButtonStyle.Primary, '✏️')];
    if (!menu) r1.push(mkBtn(`tk_b:color:${panel.id}:${b.id}`, 'اللون', ButtonStyle.Primary, '🎨'));
    r1.push(mkBtn(`tk_b:welcome:${panel.id}:${b.id}`, 'الترحيبية', ButtonStyle.Primary, '👋'),
        mkBtn(`tk_b:roles:${panel.id}:${b.id}`, 'المنشنات', ButtonStyle.Primary, '🔔'),
        mkBtn(`tk_b:preview:${panel.id}:${b.id}`, 'معاينة', ButtonStyle.Secondary, '👁️'));
    return {
        embeds: [embed],
        components: [
            row(...r1),
            row(mkBtn(`tk_b:reset:${panel.id}:${b.id}`, 'افتراضي', ButtonStyle.Secondary, '🔄'),
                mkBtn(`tk_b:del:${panel.id}:${b.id}`, `حذف ${u}`, ButtonStyle.Danger, '🗑️'),
                mkBtn(`tk_p:btns:${panel.id}`, 'رجوع', ButtonStyle.Secondary, '⬅️'))
        ]
    };
}

function confirmPayload(text, yesId, noId) {
    return {
        embeds: [new EmbedBuilder().setColor(0xED4245).setTitle('⚠️ | تأكيد').setDescription(text)],
        components: [row(mkBtn(yesId, 'تأكيد الحذف', ButtonStyle.Danger, '🗑️'), mkBtn(noId, 'إلغاء', ButtonStyle.Secondary, '↩️'))]
    };
}
function pickChannelPayload(title, desc, customId, types, extraBtn, backId) {
    const sel = new ChannelSelectMenuBuilder().setCustomId(customId).setChannelTypes(types).setPlaceholder('اختر من القائمة...');
    const btns = [mkBtn(backId, 'رجوع', ButtonStyle.Secondary, '⬅️')];
    if (extraBtn) btns.unshift(extraBtn);
    return { embeds: [new EmbedBuilder().setColor(BRAND).setTitle(title).setDescription(desc)], components: [row(sel), row(...btns)] };
}

// ───────────────────────── النشر والتحديث ─────────────────────────
async function publishPanel(guild, panel) {
    if (!panel.channelId) return { ok: false, msg: 'حدد الروم أولاً (زر 📍 الروم).' };
    if (!Object.keys(panel.buttons).length) return { ok: false, msg: `أضف ${unitOf(panel)} واحد على الأقل أولاً.` };
    const channel = guild.channels.cache.get(panel.channelId) || await guild.channels.fetch(panel.channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return { ok: false, msg: 'الروم المحدد غير موجود أو ما أكدر أرسل بيه.' };
    const payload = buildPanelMessage(guild, panel);

    if (panel.messageId && panel.messageChannelId === channel.id) {
        const msg = await channel.messages.fetch(panel.messageId).catch(() => null);
        if (msg) { try { await msg.edit(payload); return { ok: true, msg: 'تم تحديث اللوحة الموجودة بالروم.' }; } catch (e) {} }
    }
    if (panel.messageId && panel.messageChannelId) {
        const oc = guild.channels.cache.get(panel.messageChannelId);
        if (oc) { const om = await oc.messages.fetch(panel.messageId).catch(() => null); if (om) await om.delete().catch(() => {}); }
    }
    try {
        const sent = await channel.send(payload);
        panel.messageId = sent.id; panel.messageChannelId = channel.id; save();
        return { ok: true, msg: 'تم نشر اللوحة بنجاح.' };
    } catch (e) { return { ok: false, msg: `ما كدرت أرسل بالروم: ${e.message}` }; }
}
async function refreshPublished(guild, panel) {
    try {
        if (!panel.messageId || !panel.messageChannelId) return;
        const ch = guild.channels.cache.get(panel.messageChannelId);
        if (!ch) return;
        const msg = await ch.messages.fetch(panel.messageId).catch(() => null);
        if (msg) await msg.edit(buildPanelMessage(guild, panel));
    } catch (e) {}
}

// ───────────────────────── أوامر ولوحات الأدمن ─────────────────────────
const ticketCommand = new SlashCommandBuilder()
    .setName('تكت')
    .setDescription('[ خاص بالإدارة ] لوحة التحكم الكاملة بنظام التذاكر')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .setDMPermission(false);

async function handleCommand(interaction) {
    if (!isAdmin(interaction)) return interaction.reply({ content: '❌ | هذا الأمر للإدارة فقط.', ephemeral: true });
    return interaction.reply(Object.assign({ ephemeral: true }, mainPayload(interaction.guild)));
}

function getPanel(i, pid) {
    const panel = G(i.guildId).panels[pid];
    if (!panel) { respond(i, listPayload(i.guild, '❌ هذا التكت انحذف أو غير موجود.')); return null; }
    return panel;
}

async function onMain(i) {
    const act = i.customId.split(':')[1];
    if (act === 'home') return i.update(mainPayload(i.guild));
    if (act === 'list') return i.update(listPayload(i.guild));
    if (act === 'settings') return i.update(settingsPayload(i.guild));
    if (act === 'new') {
        if (Object.keys(G(i.guildId).panels).length >= 25) return i.reply({ content: '❌ وصلت للحد الأقصى (25 تكت).', ephemeral: true });
        return i.showModal(makeModal('tk_m:newpanel', 'إنشاء تكت جديد', [
            { id: 'name', label: 'اسم التكت (يظهر لك بس)', required: true, max: 50, placeholder: 'مثال: تكت الدعم الفني' }
        ]));
    }
}

async function onSelect(i) {
    const [, kind, pid, bid] = i.customId.split(':');
    if (kind === 'panel') {
        const panel = getPanel(i, i.values[0]); if (!panel) return;
        return i.update(panelPayload(i.guild, panel));
    }
    const panel = getPanel(i, pid); if (!panel) return;
    if (kind === 'btn') {
        const b = panel.buttons[i.values[0]];
        if (!b) return i.update(buttonsListPayload(panel, '❌ الزر غير موجود.'));
        return i.update(buttonPayload(panel, b));
    }
    if (kind === 'color') {
        const b = panel.buttons[bid]; if (!b) return i.update(buttonsListPayload(panel, '❌ الزر غير موجود.'));
        b.color = COLORS[i.values[0]] ? i.values[0] : 'gray'; save();
        await i.update(buttonPayload(panel, b, '✅ تم تغيير لون الزر'));
        refreshPublished(i.guild, panel);
    }
}

async function onChannelSelect(i) {
    const [, kind, pid] = i.customId.split(':');
    const val = i.values[0];
    if (kind === 'log') {
        G(i.guildId).settings.logChannelId = val; save();
        return i.update(settingsPayload(i.guild, '✅ تم تحديد روم السجلات'));
    }
    const panel = getPanel(i, pid); if (!panel) return;
    if (kind === 'room') { panel.channelId = val; save(); return i.update(panelPayload(i.guild, panel, '✅ تم تحديد الروم — اضغط 📤 نشر/تحديث لإرسال اللوحة')); }
    if (kind === 'cat') { panel.categoryId = val; save(); return i.update(panelPayload(i.guild, panel, '✅ تم تحديد الكاتجري')); }
}

async function onPanel(i) {
    const [, act, pid] = i.customId.split(':');
    const panel = getPanel(i, pid); if (!panel) return;

    switch (act) {
        case 'open': return i.update(panelPayload(i.guild, panel));
        case 'room':
            return i.update(pickChannelPayload('📍 | اختيار روم اللوحة', 'اختر الروم اللي تنرسل بيه لوحة التذاكر.', `tk_ch:room:${pid}`,
                [ChannelType.GuildText, ChannelType.GuildAnnouncement], null, `tk_p:open:${pid}`));
        case 'cat':
            return i.update(pickChannelPayload('📂 | اختيار الكاتجري', 'اختر الكاتجري اللي تنفتح بيه قنوات التذاكر.', `tk_ch:cat:${pid}`,
                [ChannelType.GuildCategory], mkBtn(`tk_p:nocat:${pid}`, 'بدون كاتجري', ButtonStyle.Danger, '🗑️'), `tk_p:open:${pid}`));
        case 'nocat': panel.categoryId = null; save(); return i.update(panelPayload(i.guild, panel, '✅ تم إزالة الكاتجري'));
        case 'name':
            return i.showModal(makeModal(`tk_m:pname:${pid}`, 'اسم التكت', [{ id: 'name', label: 'الاسم', value: panel.name, required: true, max: 50 }]));
        case 'outer':
            return i.showModal(makeModal(`tk_m:outer:${pid}`, 'تعديل الرسالة الخارجية', embedFields(panel.outer, false)));
        case 'welcome':
            return i.showModal(makeModal(`tk_m:pwelcome:${pid}`, 'الرسالة الترحيبية الافتراضية', embedFields(panel.welcome, true)));
        case 'roles':
            return i.showModal(makeModal(`tk_m:proles:${pid}`, 'المنشنات الافتراضية', [
                { id: 'roles', label: 'ايديات الرتب (مسافة بين كل ايدي)', long: true, value: panel.roles.join(' '), max: 400, placeholder: '123456789012345678 987654321098765432' }
            ]));
        case 'addbtn':
            if (Object.keys(panel.buttons).length >= 25) return i.reply({ content: '❌ وصلت للحد الأقصى (25 زر).', ephemeral: true });
            return i.showModal(makeModal(`tk_m:addbtn:${pid}`, `إضافة ${unitOf(panel)} جديد`, [
                { id: 'label', label: 'اسم الزر', required: true, max: 80, placeholder: 'تقديم / استفسار / شكوى...' },
                { id: 'emoji', label: 'إيموجي الزر (اختياري)', max: 60, placeholder: '🎫' },
                panel.mode === 'menu'
                    ? { id: 'description', label: 'الوصف (يظهر تحت الاسم)', max: 100, placeholder: 'مثال: للاستفسارات العامة' }
                    : { id: 'color', label: 'اللون (أزرق/رمادي/أخضر/أحمر)', max: 10, placeholder: 'رمادي' },
                { id: 'welcome', label: 'الرسالة الترحيبية (اختياري)', long: true, max: 4000, placeholder: 'فارغ = تستخدم الافتراضية. المتغيرات: {user} {button}...' },
                { id: 'roles', label: 'ايديات رتب المنشن (اختياري)', max: 400, placeholder: 'فارغ = تستخدم الافتراضية' }
            ]));
        case 'mode': {
            panel.mode = panel.mode === 'menu' ? 'buttons' : 'menu'; save();
            await i.update(panelPayload(i.guild, panel, `✅ تم تغيير نمط العرض إلى ${panel.mode === 'menu' ? 'قائمة منسدلة 📋' : 'أزرار 🔘'}` + (panel.messageId ? ' (وانحدثت اللوحة بالروم)' : ' — اضغط 📤 نشر/تحديث')));
            return refreshPublished(i.guild, panel);
        }
        case 'ph':
            return i.showModal(makeModal(`tk_m:ph:${pid}`, 'نص القائمة', [
                { id: 'text', label: 'النص اللي يظهر على القائمة', value: panel.placeholder || '', required: true, max: 150, placeholder: '🎫 اختر نوع التذكرة...' }
            ]));
        case 'btns': return i.update(buttonsListPayload(panel));
        case 'preview': {
            const keys = Object.keys(panel.buttons);
            const b = panel.buttons[keys[0]] || { label: 'زر', roles: [] };
            const p = buildWelcome(i.guild, panel, b, i.user, '000', G(i.guildId).settings);
            return i.reply({ content: `👁️ **معاينة الرسالة الترحيبية الافتراضية** (بالتذكرة الحقيقية يتم المنشن فعلياً):\n${p.content}`, embeds: p.embeds, components: [controlsRow(null, true)], ephemeral: true });
        }
        case 'publish': {
            await i.deferUpdate();
            const r = await publishPanel(i.guild, panel);
            return i.editReply(panelPayload(i.guild, panel, (r.ok ? '✅ ' : '❌ ') + r.msg));
        }
        case 'del':
            return i.update(confirmPayload(`متأكد تبي تحذف التكت **${panel.name}**؟\nراح تنحذف لوحته من الروم وكل أزراره. (التذاكر المفتوحة حالياً ما تتأثر)`, `tk_p:delyes:${pid}`, `tk_p:open:${pid}`));
        case 'delyes': {
            if (panel.messageId && panel.messageChannelId) {
                const ch = i.guild.channels.cache.get(panel.messageChannelId);
                if (ch) { const m = await ch.messages.fetch(panel.messageId).catch(() => null); if (m) await m.delete().catch(() => {}); }
            }
            delete G(i.guildId).panels[pid]; save();
            return i.update(listPayload(i.guild, `🗑️ تم حذف التكت ${panel.name}`));
        }
    }
}

async function onBtn(i) {
    const [, act, pid, bid] = i.customId.split(':');
    const panel = getPanel(i, pid); if (!panel) return;
    const b = panel.buttons[bid];
    if (!b) return i.update(buttonsListPayload(panel, '❌ الزر غير موجود.'));

    switch (act) {
        case 'name':
            return i.showModal(makeModal(`tk_m:bname:${pid}:${bid}`, `اسم ${unitOf(panel)}`, [
                { id: 'label', label: `اسم ${unitOf(panel)}`, value: b.label, required: true, max: 80 },
                { id: 'emoji', label: 'الإيموجي (اختياري)', value: b.emoji, max: 60 },
                ...(panel.mode === 'menu' ? [{ id: 'description', label: 'الوصف (يظهر تحت الاسم بالقائمة)', value: b.description || '', max: 100, placeholder: 'مثال: للاستفسارات العامة' }] : [])
            ]));
        case 'color': {
            const sel = new StringSelectMenuBuilder().setCustomId(`tk_sel:color:${pid}:${bid}`).setPlaceholder('اختر لون الزر...')
                .addOptions(Object.entries(COLORS).map(([k, v]) => ({ label: v.label, value: k, emoji: emojiObj(v.emoji), default: b.color === k })));
            return i.update({
                embeds: [new EmbedBuilder().setColor(BRAND).setTitle('🎨 | لون الزر').setDescription('اختر اللون الجديد للزر.')],
                components: [row(sel), row(mkBtn(`tk_sel:btn:${pid}`, 'رجوع', ButtonStyle.Secondary, '⬅️').setCustomId(`tk_b:back:${pid}:${bid}`))]
            });
        }
        case 'back': return i.update(buttonPayload(panel, b));
        case 'welcome':
            return i.showModal(makeModal(`tk_m:bwelcome:${pid}:${bid}`, `ترحيبية زر: ${short(b.label, 25)}`, embedFields(effWelcome(panel, b), true)));
        case 'roles':
            return i.showModal(makeModal(`tk_m:broles:${pid}:${bid}`, 'منشنات هذا الزر', [
                { id: 'roles', label: 'ايديات الرتب (فارغ = الافتراضية)', long: true, value: b.roles.join(' '), max: 400 }
            ]));
        case 'preview': {
            const p = buildWelcome(i.guild, panel, b, i.user, '000', G(i.guildId).settings);
            return i.reply({ content: `👁️ **معاينة زر «${b.label}»**:\n${p.content}`, embeds: p.embeds, components: [controlsRow(null, true)], ephemeral: true });
        }
        case 'reset': b.welcome = null; b.roles = []; save(); return i.update(buttonPayload(panel, b, '✅ رجع للإعدادات الافتراضية'));
        case 'del': return i.update(confirmPayload(`متأكد تبي تحذف الزر **${b.label}**؟`, `tk_b:delyes:${pid}:${bid}`, `tk_b:back:${pid}:${bid}`));
        case 'delyes': {
            delete panel.buttons[bid]; save();
            await i.update(buttonsListPayload(panel, `🗑️ تم حذف الزر ${b.label}`));
            return refreshPublished(i.guild, panel);
        }
    }
}

async function onSet(i) {
    const [, act, key] = i.customId.split(':');
    const g = G(i.guildId);
    if (act === 'log') {
        return i.update(pickChannelPayload('📜 | روم السجلات', 'اختر الروم اللي تنرسل بيه سجلات التذاكر ونسخ المحادثات والتقييمات.', 'tk_ch:log',
            [ChannelType.GuildText, ChannelType.GuildAnnouncement], mkBtn('tk_set:logclear', 'إزالة الروم', ButtonStyle.Danger, '🗑️'), 'tk_main:settings'));
    }
    if (act === 'logclear') { g.settings.logChannelId = null; save(); return i.update(settingsPayload(i.guild, '✅ تم إزالة روم السجلات')); }
    if (act === 'limits') {
        return i.showModal(makeModal('tk_m:limits', 'الحدود والإغلاق التلقائي', [
            { id: 'max', label: 'أقصى تذاكر مفتوحة لكل عضو (1-10)', value: String(g.settings.maxPerUser), required: true, max: 2 },
            { id: 'inactive', label: 'الإغلاق التلقائي بالدقائق (0 = مطفي)', value: String(g.settings.inactivityMinutes), required: true, max: 5 }
        ]));
    }
    if (act === 'toggle' && ['allowUserClose', 'transcriptDM', 'rating'].includes(key)) {
        g.settings[key] = !g.settings[key]; save();
        return i.update(settingsPayload(i.guild));
    }
}

async function onModal(i) {
    const [, kind, pid, bid] = i.customId.split(':');
    const g = G(i.guildId);
    const get = k => { try { return i.fields.getTextInputValue(k).trim(); } catch (e) { return ''; } };

    if (kind === 'newpanel') {
        const panel = newPanel(get('name') || 'تكت جديد', g.panels);
        g.panels[panel.id] = panel; save();
        return respond(i, panelPayload(i.guild, panel, '✅ تم إنشاء التكت — حدد الروم وأضف الأزرار ثم انشره'));
    }
    if (kind === 'limits') {
        const max = parseInt(get('max'), 10), inactive = parseInt(get('inactive'), 10);
        if (!(max >= 1 && max <= 10) || !(inactive >= 0 && inactive <= 10080)) return respond(i, settingsPayload(i.guild, '❌ قيم غير صالحة (العدد 1-10 والدقائق 0-10080)'));
        g.settings.maxPerUser = max; g.settings.inactivityMinutes = inactive; save();
        return respond(i, settingsPayload(i.guild, '✅ تم حفظ الحدود'));
    }

    const panel = getPanel(i, pid); if (!panel) return;

    if (kind === 'ph') {
        panel.placeholder = get('text') || panel.placeholder; save();
        await respond(i, panelPayload(i.guild, panel, '✅ تم تغيير نص القائمة'));
        return refreshPublished(i.guild, panel);
    }
    if (kind === 'pname') { panel.name = get('name') || panel.name; save(); return respond(i, panelPayload(i.guild, panel, '✅ تم تغيير الاسم')); }
    if (kind === 'outer') {
        const r = readEmbed(get);
        if (r.err) return respond(i, panelPayload(i.guild, panel, '❌ ' + r.err));
        panel.outer = r.cfg; save();
        await respond(i, panelPayload(i.guild, panel, '✅ تم تحديث الرسالة الخارجية' + (panel.messageId ? ' (وانحدثت بالروم)' : '')));
        return refreshPublished(i.guild, panel);
    }
    if (kind === 'pwelcome') {
        const r = readEmbed(get);
        if (r.err) return respond(i, panelPayload(i.guild, panel, '❌ ' + r.err));
        panel.welcome = r.cfg; save();
        return respond(i, panelPayload(i.guild, panel, '✅ تم تحديث الرسالة الترحيبية الافتراضية'));
    }
    if (kind === 'proles') {
        const r = parseRoleIds(i.guild, get('roles'));
        panel.roles = r.valid; save();
        return respond(i, panelPayload(i.guild, panel, `✅ تم حفظ المنشنات (${r.valid.length})` + (r.invalid.length ? ` • ⚠️ تجاهلت ايديات غير صالحة: ${r.invalid.join(' ')}` : '')));
    }
    if (kind === 'addbtn') {
        const label = get('label');
        if (!label) return respond(i, panelPayload(i.guild, panel, '❌ لازم تكتب اسم للزر'));
        const emoji = cleanEmoji(get('emoji'));
        const b = newButton(panel, label, emoji || '', parseColorName(get('color')));
        if (panel.mode === 'menu') b.description = get('description');
        const wText = get('welcome');
        if (wText) b.welcome = Object.assign({}, panel.welcome, { description: wText });
        const r = parseRoleIds(i.guild, get('roles'));
        b.roles = r.valid;
        panel.buttons[b.id] = b; save();
        let notice = `✅ تم إضافة ${unitOf(panel)} ${label}`;
        if (emoji === null) notice += ' • ⚠️ الإيموجي غير صالح فتم تجاهله';
        if (r.invalid.length) notice += ` • ⚠️ ايديات غير صالحة: ${r.invalid.join(' ')}`;
        await respond(i, buttonPayload(panel, b, notice));
        return refreshPublished(i.guild, panel);
    }

    const b = panel.buttons[bid];
    if (!b) return respond(i, buttonsListPayload(panel, '❌ الزر غير موجود.'));

    if (kind === 'bname') {
        const label = get('label'); const emoji = cleanEmoji(get('emoji'));
        if (label) b.label = label;
        if (panel.mode === 'menu') b.description = get('description');
        b.emoji = emoji || '';
        save();
        await respond(i, buttonPayload(panel, b, '✅ تم تعديل الزر' + (emoji === null ? ' • ⚠️ الإيموجي غير صالح فتم تجاهله' : '')));
        return refreshPublished(i.guild, panel);
    }
    if (kind === 'bwelcome') {
        const r = readEmbed(get);
        if (r.err) return respond(i, buttonPayload(panel, b, '❌ ' + r.err));
        b.welcome = r.cfg; save();
        return respond(i, buttonPayload(panel, b, '✅ تم حفظ الرسالة الترحيبية الخاصة بالزر'));
    }
    if (kind === 'broles') {
        const r = parseRoleIds(i.guild, get('roles'));
        b.roles = r.valid; save();
        return respond(i, buttonPayload(panel, b, `✅ تم حفظ منشنات الزر (${r.valid.length})` + (r.invalid.length ? ` • ⚠️ تجاهلت: ${r.invalid.join(' ')}` : '')));
    }
}

// ───────────────────────── فتح التذكرة ─────────────────────────
function userTickets(guild, g, userId, panelId) {
    const found = []; let changed = false;
    for (const [cid, t] of Object.entries(g.tickets)) {
        if (!guild.channels.cache.has(cid)) { delete g.tickets[cid]; changed = true; continue; }
        if (t.ownerId === userId && t.panelId === panelId) found.push(cid);
    }
    if (changed) save();
    return found;
}

async function onOpen(i, client, selPid, selBid) {
    const parts = i.customId.split(':');
    const pid = selPid || parts[1], bid = selBid || parts[2];
    const g = G(i.guildId);
    const panel = g.panels[pid];
    const b = panel && panel.buttons[bid];
    if (!b) return i.reply({ content: '❌ | هذا الزر لم يعد متوفراً أو انحذف.', ephemeral: true });

    const existing = userTickets(i.guild, g, i.user.id, pid);
    if (existing.length >= g.settings.maxPerUser) {
        return i.reply({ content: `❌ | وصلت للحد الأقصى من التذاكر المفتوحة (${g.settings.maxPerUser}): ${existing.map(c => `<#${c}>`).join(' ')}`, ephemeral: true });
    }
    await i.deferReply({ ephemeral: true });

    try {
        g.counter = (g.counter || 0) + 1;
        const number = String(g.counter).padStart(3, '0');
        save();

        const guild = i.guild;
        const roles = effRoles(panel, b).filter(r => guild.roles.cache.has(r));
        const allow = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles, PermissionFlagsBits.EmbedLinks];
        const overwrites = [
            { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
            { id: i.user.id, allow },
            ...roles.map(r => ({ id: r, allow })),
            { id: client.user.id, allow: [...allow, PermissionFlagsBits.ManageChannels, PermissionFlagsBits.ManageMessages] }
        ];
        const cat = panel.categoryId && guild.channels.cache.get(panel.categoryId);
        const slug = b.label.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'ticket';

        const channel = await guild.channels.create({
            name: `${slug}-${number}`,
            type: ChannelType.GuildText,
            parent: cat && cat.type === ChannelType.GuildCategory ? cat.id : undefined,
            topic: short(`Ticket #${number} • ${b.label} • ${i.user.tag} (${i.user.id})`, 1000),
            permissionOverwrites: overwrites
        });

        g.tickets[channel.id] = { number, panelId: pid, btnId: bid, label: b.label, ownerId: i.user.id, roles, claimedBy: null, createdAt: Date.now() };
        save();

        const w = buildWelcome(guild, panel, b, i.user, number, g.settings);
        await channel.send({ content: w.content, embeds: w.embeds, components: [controlsRow(null)], allowedMentions: w.allowedMentions });
        await i.editReply({ content: `✅ | تم فتح تذكرتك: ${channel}` });

        const logCh = g.settings.logChannelId && guild.channels.cache.get(g.settings.logChannelId);
        if (logCh) {
            logCh.send({
                embeds: [new EmbedBuilder().setColor(0x57F287).setTitle(`📥 | تذكرة جديدة #${number}`).addFields(
                    { name: '🏷️ النوع', value: b.label, inline: true },
                    { name: '👤 الفاتح', value: `<@${i.user.id}>`, inline: true },
                    { name: '📍 القناة', value: `${channel}`, inline: true }).setTimestamp()],
                allowedMentions: { parse: [] }
            }).catch(() => {});
        }
    } catch (e) {
        console.error('[tickets] فشل فتح التذكرة:', e);
        await i.editReply({ content: `❌ | ما كدرت أفتح التذكرة: ${e.message}\nتأكد إن البوت عنده صلاحيات (إدارة القنوات) وإن الكاتجري مو ممتلئ.` }).catch(() => {});
    }
}

// ───────────────────────── داخل التذكرة ─────────────────────────
async function onTicket(i, client) {
    const g = G(i.guildId);
    const t = g.tickets[i.channelId];
    const [ns, act] = i.customId.split(':');
    if (!t) return i.reply({ content: '❌ | هذي القناة مو تذكرة مسجلة بالنظام.', ephemeral: true });
    const staff = isStaff(i.member, t);
    const isOwner = i.user.id === t.ownerId;
    const deny = () => i.reply({ content: '❌ | هذا الخيار للإداريين فقط.', ephemeral: true });

    if (ns === 'tk_t') {
        if (act === 'claim') {
            if (!staff) return deny();
            if (t.claimedBy && t.claimedBy !== i.user.id) return i.reply({ content: `❌ | التذكرة مستلمة من <@${t.claimedBy}>`, ephemeral: true, allowedMentions: { parse: [] } });
            const un = t.claimedBy === i.user.id;
            t.claimedBy = un ? null : i.user.id; save();
            await i.update({ components: [controlsRow(un ? null : i.member.displayName)] });
            return i.followUp({
                content: un ? `↩️ ${i.user} تخلى عن استلام التذكرة.` : `🙋 <@${t.ownerId}> تم استلام تذكرتك من قبل ${i.user}`,
                allowedMentions: { users: [i.user.id, t.ownerId] }
            });
        }
        if (act === 'close') {
            if (!staff && !(isOwner && g.settings.allowUserClose)) return deny();
            return i.showModal(makeModal('tk_tm:close', 'إغلاق التذكرة', [{ id: 'reason', label: 'سبب الإغلاق (اختياري)', long: true, max: 500 }]));
        }
        if (act === 'add' || act === 'remove') {
            if (!staff) return deny();
            return i.reply({
                content: act === 'add' ? '➕ اختر العضو اللي تبي تضيفه للتذكرة:' : '➖ اختر العضو اللي تبي تشيله من التذكرة:',
                components: [row(new UserSelectMenuBuilder().setCustomId(`tk_tu:${act}`).setPlaceholder('اختر عضو...'))],
                ephemeral: true
            });
        }
        if (act === 'rename') {
            if (!staff) return deny();
            return i.showModal(makeModal('tk_tm:rename', 'تغيير اسم التذكرة', [{ id: 'name', label: 'الاسم الجديد', value: i.channel.name, required: true, max: 90 }]));
        }
    }

    if (ns === 'tk_tu') {
        if (!staff) return deny();
        const target = i.values[0];
        if (act === 'add') {
            await i.channel.permissionOverwrites.edit(target, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true, EmbedLinks: true });
            await i.update({ content: `✅ تمت إضافة <@${target}>`, components: [] });
            return i.channel.send({ content: `➕ تمت إضافة <@${target}> للتذكرة بواسطة ${i.user}`, allowedMentions: { users: [target] } });
        }
        if (act === 'remove') {
            if (target === t.ownerId || target === client.user.id) return i.update({ content: '❌ ما تكدر تشيل صاحب التذكرة أو البوت.', components: [] });
            await i.channel.permissionOverwrites.delete(target);
            await i.update({ content: `✅ تمت إزالة <@${target}>`, components: [] });
            return i.channel.send({ content: `➖ تمت إزالة <@${target}> من التذكرة بواسطة ${i.user}`, allowedMentions: { parse: [] } });
        }
    }

    if (ns === 'tk_tm') {
        if (act === 'close') {
            if (!staff && !(isOwner && g.settings.allowUserClose)) return deny();
            if (t.closing) return i.reply({ content: '⏳ التذكرة قيد الإغلاق.', ephemeral: true });
            t.closing = true;
            const reason = (i.fields.getTextInputValue('reason') || '').trim() || 'بدون سبب';
            await i.deferReply();
            await i.editReply({ embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`🔒 ${i.user} يقفل التذكرة...\nجاري حفظ المحادثة وراح تنحذف القناة بعد ثواني.\n**السبب:** ${short(reason, 500)}`)] });
            return finalizeClose(client, i.guild, i.channel, t, { closerId: i.user.id, reason });
        }
        if (act === 'rename') {
            if (!staff) return deny();
            await i.deferReply({ ephemeral: true });
            const name = i.fields.getTextInputValue('name').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 90);
            if (!name) return i.editReply({ content: '❌ اسم غير صالح.' });
            await i.channel.setName(name);
            return i.editReply({ content: `✅ تم تغيير الاسم إلى **${name}**` });
        }
    }
}

// ───────────────────────── الإغلاق والسجلات ─────────────────────────
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function buildTranscript(channel) {
    const all = []; let before;
    for (let n = 0; n < 20; n++) {
        const batch = await channel.messages.fetch(Object.assign({ limit: 100 }, before ? { before } : {}));
        if (!batch.size) break;
        all.push(...batch.values());
        before = batch.last().id;
        if (batch.size < 100) break;
    }
    all.reverse();
    const css = 'body{background:#313338;color:#dbdee1;font-family:Segoe UI,Tahoma,sans-serif;margin:0;padding:20px}.h{border-bottom:1px solid #444;padding-bottom:10px;margin-bottom:15px}.m{display:flex;gap:12px;margin:12px 0}.m img.a{width:40px;height:40px;border-radius:50%}.n{font-weight:600;color:#fff}.t{color:#949ba4;font-size:12px;margin-inline-start:8px}.c{white-space:pre-wrap;word-break:break-word}.e{border-inline-start:4px solid #5865f2;background:#2b2d31;padding:8px 12px;margin-top:4px;border-radius:4px}.bot{background:#5865f2;color:#fff;font-size:10px;border-radius:3px;padding:1px 4px;margin-inline-start:6px}img.att{max-width:400px;max-height:300px;display:block;margin-top:4px;border-radius:4px}a{color:#00a8fc}';
    const body = all.map(m => {
        const atts = [...m.attachments.values()].map(a => (a.contentType || '').startsWith('image/')
            ? `<a href="${esc(a.url)}"><img class="att" src="${esc(a.url)}"></a>`
            : `<div><a href="${esc(a.url)}">📎 ${esc(a.name)}</a></div>`).join('');
        const embeds = m.embeds.map(e => `<div class="e">${e.title ? `<b>${esc(e.title)}</b><br>` : ''}${esc(e.description || '')}</div>`).join('');
        return `<div class="m"><img class="a" src="${esc(m.author.displayAvatarURL({ size: 64, extension: 'png' }))}"><div><span class="n">${esc(m.member ? m.member.displayName : m.author.username)}</span>${m.author.bot ? '<span class="bot">BOT</span>' : ''}<span class="t">${new Date(m.createdTimestamp).toISOString().replace('T', ' ').slice(0, 19)} UTC</span><div class="c">${esc(m.cleanContent)}</div>${atts}${embeds}</div></div>`;
    }).join('\n');
    const html = `<!DOCTYPE html><html dir="rtl"><head><meta charset="utf-8"><title>${esc(channel.name)}</title><style>${css}</style></head><body><div class="h"><h2>#${esc(channel.name)}</h2><div>${esc(channel.guild.name)} • ${all.length} رسالة</div></div>${body}</body></html>`;
    return { buf: Buffer.from(html, 'utf8'), count: all.length };
}

function ratingRow(guildId, t) {
    const r = new ActionRowBuilder();
    for (let n = 1; n <= 5; n++) r.addComponents(mkBtn(`tk_rate:${guildId}:${n}:${t.number}:${t.claimedBy || 0}`, `${n} ⭐`, ButtonStyle.Secondary));
    return r;
}

async function finalizeClose(client, guild, channel, t, { closerId, reason }) {
    const g = G(guild.id);
    const s = g.settings;
    let tr = null;
    try { tr = await buildTranscript(channel); } catch (e) { console.error('[tickets] فشل بناء السجل:', e.message); }
    const mkFile = () => new AttachmentBuilder(tr.buf, { name: `transcript-${t.number}.html` });

    const logEmbed = new EmbedBuilder().setColor(0xED4245).setTitle(`🔒 | إغلاق تذكرة #${t.number}`).addFields(
        { name: '🏷️ النوع', value: t.label, inline: true },
        { name: '👤 الفاتح', value: `<@${t.ownerId}>`, inline: true },
        { name: '🙋 المستلم', value: t.claimedBy ? `<@${t.claimedBy}>` : 'لا أحد', inline: true },
        { name: '🔒 أغلقها', value: closerId ? `<@${closerId}>` : 'تلقائي (عدم نشاط)', inline: true },
        { name: '⏱️ المدة', value: fmtDuration(Date.now() - t.createdAt), inline: true },
        { name: '💬 الرسائل', value: tr ? String(tr.count) : '—', inline: true },
        { name: '📝 السبب', value: short(reason, 1000) }
    ).setTimestamp();
    const logCh = s.logChannelId && guild.channels.cache.get(s.logChannelId);
    if (logCh) await logCh.send({ embeds: [logEmbed], files: tr ? [mkFile()] : [], allowedMentions: { parse: [] } }).catch(() => {});

    try {
        const user = await client.users.fetch(t.ownerId);
        const dm = {
            embeds: [new EmbedBuilder().setColor(0xED4245).setTitle(`🔒 | تم إغلاق تذكرتك #${t.number}`)
                .setDescription(`**السيرفر:** ${guild.name}\n**النوع:** ${t.label}\n**السبب:** ${short(reason, 500)}`)
                .setFooter({ text: s.rating && s.logChannelId ? 'قيّم الدعم بالأزرار بالأسفل ⭐' : guild.name })],
            components: (s.rating && s.logChannelId) ? [ratingRow(guild.id, t)] : []
        };
        if (s.transcriptDM && tr) dm.files = [mkFile()];
        await user.send(dm);
    } catch (e) {}

    delete g.tickets[channel.id]; save();
    setTimeout(() => channel.delete(`Ticket #${t.number} closed`).catch(() => {}), 4000);
}

async function onRate(i) {
    const [, gid, stars, num, claimer] = i.customId.split(':');
    const gdata = db().guilds[gid];
    const guild = i.client.guilds.cache.get(gid);
    const logId = gdata && gdata.settings && gdata.settings.logChannelId;
    const logCh = guild && logId && guild.channels.cache.get(logId);
    if (logCh) {
        await logCh.send({
            embeds: [new EmbedBuilder().setColor(0xFEE75C).setTitle('⭐ | تقييم جديد').addFields(
                { name: 'التقييم', value: '⭐'.repeat(parseInt(stars, 10)) + ` (${stars}/5)`, inline: true },
                { name: 'التذكرة', value: `#${num}`, inline: true },
                { name: 'العضو', value: `<@${i.user.id}>`, inline: true },
                { name: 'المستلم', value: claimer && claimer !== '0' ? `<@${claimer}>` : 'لا أحد', inline: true }).setTimestamp()],
            allowedMentions: { parse: [] }
        }).catch(() => {});
    }
    return i.update({ embeds: [new EmbedBuilder().setColor(0x57F287).setDescription(`شكراً لتقييمك! ${'⭐'.repeat(parseInt(stars, 10))}`)], components: [] });
}

// ───────────────────────── الإغلاق التلقائي ─────────────────────────
let loopStarted = false;
function startLoop(client) {
    if (loopStarted) return;
    loopStarted = true;
    setInterval(() => checkInactivity(client).catch(e => console.error('[tickets] خطأ بالإغلاق التلقائي:', e)), 5 * 60 * 1000);
}
async function checkInactivity(client) {
    for (const [gid, g] of Object.entries(db().guilds)) {
        const mins = g.settings && g.settings.inactivityMinutes;
        if (!mins) continue;
        const guild = client.guilds.cache.get(gid);
        if (!guild) continue;
        for (const [cid, t] of Object.entries(g.tickets || {})) {
            const ch = guild.channels.cache.get(cid);
            if (!ch) { delete g.tickets[cid]; save(); continue; }
            if (t.closing) continue;
            const last = ch.lastMessageId ? SnowflakeUtil.timestampFrom(ch.lastMessageId) : 0;
            if (Date.now() - Math.max(last, t.createdAt) < mins * 60000) continue;
            t.closing = true;
            await ch.send({ embeds: [new EmbedBuilder().setColor(0xED4245).setDescription(`⏰ تم إغلاق التذكرة تلقائياً بسبب عدم النشاط لمدة ${fmtMinutes(mins)}.`)] }).catch(() => {});
            await finalizeClose(client, guild, ch, t, { closerId: null, reason: `عدم النشاط لمدة ${fmtMinutes(mins)}` });
        }
    }
}

// ───────────────────────── الموجّه الرئيسي ─────────────────────────
async function safe(interaction, fn) {
    try { await fn(); } catch (e) {
        console.error('[tickets] خطأ:', e);
        try {
            const msg = { content: '❌ | صار خطأ داخلي بنظام التذاكر.', ephemeral: true };
            if (interaction.deferred || interaction.replied) await interaction.followUp(msg);
            else await interaction.reply(msg);
        } catch (_) {}
    }
}

async function handleInteraction(interaction, client) {
    if (interaction.isChatInputCommand && interaction.isChatInputCommand()) {
        if (interaction.commandName === 'تكت') await safe(interaction, () => handleCommand(interaction));
        return;
    }
    const id = interaction.customId;
    if (typeof id !== 'string' || !id.startsWith('tk_')) return;
    startLoop(client || interaction.client);

    await safe(interaction, async () => {
        const ns = id.split(':')[0];
        if (ns === 'tk_rate') return onRate(interaction);
        if (!interaction.inGuild()) return;
        if (ns === 'tk_open') return onOpen(interaction, client || interaction.client);
        if (ns === 'tk_menu') {
            const mpid = id.split(':')[1];
            const mpanel = G(interaction.guildId).panels[mpid];
            // يرجّع القائمة لشكلها الأصلي عشان العضو يكدر يختار نفس الخيار مرة ثانية
            if (mpanel && interaction.message) interaction.message.edit({ components: panelComponents(mpanel) }).catch(() => {});
            return onOpen(interaction, client || interaction.client, mpid, interaction.values[0]);
        }
        if (ns === 'tk_t' || ns === 'tk_tu' || ns === 'tk_tm') return onTicket(interaction, client || interaction.client);

        // باقي الأنظمة: إدارة فقط
        if (!isAdmin(interaction)) return interaction.reply({ content: '❌ | هذا الخيار للإدارة فقط.', ephemeral: true });
        switch (ns) {
            case 'tk_main': return onMain(interaction);
            case 'tk_sel': return onSelect(interaction);
            case 'tk_ch': return onChannelSelect(interaction);
            case 'tk_p': return onPanel(interaction);
            case 'tk_b': return onBtn(interaction);
            case 'tk_set': return onSet(interaction);
            case 'tk_m': return onModal(interaction);
        }
    });
}

module.exports = { ticketCommand, handleCommand, handleInteraction, startLoop };
