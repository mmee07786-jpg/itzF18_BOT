// cogs/raidlines.js  (discord.js v14)
const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
} = require('discord.js');
const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, '..', 'data', 'raidlines.json');
const TOTAL = 70;                   // عدد الاينات
const PER_BLOCK = 10;               // كل كم لاين يجي فاصل
const DEFAULT_PING = '@everyone @here';
const TEMP_MS = 3000;               // رسائل الخطأ + أمر q تنحذف بعد 3 ثواني
const MEMBER_COOLDOWN_MS = 10000;   // انتظار 10 ثواني بين لاين ولاين للعضو
const cooldowns = new Map();        // guildId:userId -> وقت ما يكدر يحجز قبله

// ---------- تخزين (كل سيرفر له بياناته المستقلة حسب guildId) ----------
function load() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return {}; }
}
function save(db) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}
function getGuild(db, id) {
  if (!db[id]) db[id] = { clan: 'CLAN', lines: {}, channelId: null, messageId: null, ping: DEFAULT_PING };
  return db[id];
}
function getPing(g) {
  return typeof g.ping === 'string' ? g.ping : DEFAULT_PING;
}

// ✅ يشيل نفس العضو/الاسم من أي لاين ثاني (غير اللاين الجديد) — حتى ما يصير مكرر
function removeFromOtherLines(g, val, exceptNum) {
  const removed = [];
  const target = String(val).toLowerCase();
  for (const [k, v] of Object.entries(g.lines)) {
    if (Number(k) !== exceptNum && String(v).toLowerCase() === target) {
      delete g.lines[k];
      removed.push(Number(k));
    }
  }
  return removed;
}

// ---------- بناء الايمبد ----------
function buildEmbed(g) {
  const sep = '─── ─── ─── ─── ─── ─── ─── ───';
  let desc = `${sep}\n\n`;
  for (let i = 1; i <= TOTAL; i++) {
    const n = String(i).padStart(2, '0');
    const v = g.lines[i];
    desc += `▸ **Q${n}** ──${v ? ' ' + v : ''}\n`;
    if (i % PER_BLOCK === 0) desc += `\n${sep}\n\n`;
  }
  desc += `*Tell me your line if you are not listed.*`;

  return new EmbedBuilder()
    .setColor(0xff5500)
    .setTitle(`🔥  RAID LINES [${g.clan}]  🔥`)
    .setDescription(desc)
    .addFields(
      {
        name: '📖 How to use',
        value:
          `\`q67\` → reserve your own line (members, 10s cooldown)\n` +
          `\`q9\` → changed your mind? type the new number and your old line is cleared\n` +
          `\`q1 @user\` → put a member in a line (admins)\n` +
          `\`q @user\` → remove a member from the list (admins)\n` +
          `\`q4 name\` → use a plain-text name (admins)`,
      },
      {
        name: '🔐 Who can use it',
        value: 'Members can only reserve their own line. Everything else needs **Manage Server**.',
      },
      {
        name: '⚙️ Slash commands (admins)',
        value:
          '`/raid-lines send` · send this message\n' +
          '`/raid-lines clan` · change clan name\n' +
          '`/raid-lines set` · set a line\n' +
          '`/raid-lines clear` · empty one line\n' +
          '`/raid-lines reset` · empty all lines\n' +
          '`/raid-lines ping` · choose who the bot pings',
      },
    )
    .setFooter({ text: `RAID LINES • ${g.clan}` });
}

function buildButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('rl_clear')
      .setLabel('Clear All')
      .setEmoji('🗑️')
      .setStyle(ButtonStyle.Danger),
  );
}

// منشن الرسالة عند الإرسال (البنك الوحيد)
function sendMentions(g) {
  const p = getPing(g);
  const parse = [];
  if (/@everyone|@here/.test(p)) parse.push('everyone');
  const roles = [...p.matchAll(/<@&(\d+)>/g)].map(m => m[1]);
  return { parse, roles };
}

async function refreshMessage(client, g) {
  if (!g.channelId || !g.messageId) return false;
  try {
    const ch = await client.channels.fetch(g.channelId);
    const msg = await ch.messages.fetch(g.messageId);
    await msg.edit({
      content: getPing(g) || null,
      embeds: [buildEmbed(g)],
      components: [buildButtons()],
      allowedMentions: { parse: [] }, // التعديل ما يسوي بنك لأحد
    });
    return true;
  } catch { return false; }
}

// تحويل المدخل: منشن <@id> أو آيدي أو اسم عادي
function parseValue(raw) {
  const v = (raw || '').trim();
  if (!v || v === '-') return null;
  const m = v.match(/^<@!?(\d+)>$/);
  if (m) return `<@${m[1]}>`;
  if (/^\d{15,20}$/.test(v)) return `<@${v}>`;
  return v;
}

function isAdmin(i) {
  return i.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
}

// ---------- أوامر q (بدون علامة !) ----------
// العضو:  q67        → يحجز لاينه بنفسه (كل 10 ثواني). إذا كان حاجز لاين قبل، ينتقل للجديد وينحذف القديم
// الإدارة: q1 @user   → يحط العضو بلاين 1 (وينشال من لاينه القديم)
//          q1         → يحط نفسه
//          q @user    → يشيل العضو من القائمة
// ترجع false إذا الرسالة كلام عادي، حتى تكمل باقي الأنظمة شغلها
async function handleMessage(message) {
  if (!message.guild || message.author.bot) return false;

  const m = message.content.trim().match(/^q(\d{1,2})?(?:[ \t]+(.+))?$/i);
  if (!m) return false;

  const num = m[1] ? parseInt(m[1], 10) : null;
  const extra = (m[2] || '').trim();
  // المنشن من نص الرسالة فقط (حتى الرد على رسالة شخص ما ينحسب منشن)
  const mention = extra.match(/<@!?(\d+)>/);
  const isStaff = message.member?.permissions.has(PermissionFlagsBits.ManageGuild);

  // "q" لحالها كلام عادي
  if (num === null && !extra) return false;
  // العضو: "q1 كلام" أو "q كلام" بدون منشن = كلام عادي
  if (!isStaff && !mention && (extra || num === null)) return false;

  const db = load();
  const g = getGuild(db, message.guildId);

  // "q كلام" من الإداري: أمر حذف بس إذا منشن/آيدي أو اسم موجود بالقائمة
  if (num === null && !mention && !/^\d{15,20}$/.test(extra)) {
    const exists = Object.values(g.lines).some(v => String(v).toLowerCase() === extra.toLowerCase());
    if (!exists) return false;
  }

  // سيرفر ما مستخدم اللاينات: ما نزعج الأعضاء
  if (!isStaff && !g.messageId) return false;

  // رد مؤقت: ينحذف هو وأمر q بعد 3 ثواني
  const reply = async (content) => {
    const sent = await message.reply({ content, allowedMentions: { parse: [], repliedUser: false } }).catch(() => null);
    setTimeout(() => {
      sent?.delete().catch(() => {});
      message.delete().catch(() => {});
    }, TEMP_MS);
  };

  // العضو العادي: بس يحجز لاينه (q67). منشن عضو ثاني للإدارة فقط
  if (!isStaff && (num === null || extra)) {
    await reply('❌ هذا الأمر للإدارة فقط.\nتكدر تحجز لاينك بس: `q67`');
    return true;
  }

  if (!g.messageId) {
    await reply('❌ ما كو رسالة لاينات مرسلة. استخدم /raid-lines send أول.');
    return true;
  }

  if (num !== null && (num < 1 || num > TOTAL)) {
    await reply(`❌ رقم اللاين لازم من 1 إلى ${TOTAL}.`);
    return true;
  }

  // ===== مسار العضو العادي =====
  if (!isStaff) {
    const me = `<@${message.author.id}>`;

    if (g.lines[num] === me) {
      await reply('❌ انت حاجز هذا اللاين من قبل.');
      return true;
    }
    if (g.lines[num]) {
      await reply('❌ هذا اللاين محجوز، وبس الإدارة تكدر تشيله.');
      return true;
    }

    const key = `${message.guildId}:${message.author.id}`;
    const wait = (cooldowns.get(key) || 0) - Date.now();
    if (wait > 0) {
      await reply(`⏳ انتظر ${Math.ceil(wait / 1000)} ثواني قبل ما تحجز لاين ثاني.`);
      return true;
    }

    // ✅ إذا كان حاجز لاين قبل (مثلاً Q11) وكتب لاين جديد (Q9): ينحذف القديم ويبقى الجديد بس
    removeFromOtherLines(g, me, num);
    g.lines[num] = me;
    cooldowns.set(key, Date.now() + MEMBER_COOLDOWN_MS);
    save(db);
    await refreshMessage(message.client, g);
    await message.delete().catch(() => {}); // يحتاج صلاحية Manage Messages
    return true;
  }

  // ===== مسار الإدارة =====
  const selfVal = `<@${message.author.id}>`;
  const val = mention
    ? `<@${mention[1]}>`
    : (extra ? parseValue(extra) : selfVal);

  // رفض "@" لحاله أو منشن مو صحيح (ما انحل لعضو)
  if (!val || (!mention && val.startsWith('@'))) {
    await reply('❌ منشن العضو أو اكتب اسمه.\nمثال: `q1 @user` أو `q @user`');
    return true;
  }

  if (num !== null) {
    // إضافة: q1 @user (وينشال من لاينه القديم إذا كان بلاين ثاني)
    removeFromOtherLines(g, val, num);
    g.lines[num] = val;
  } else {
    // حذف: q @user (يشيله من كل الاينات)
    let removed = 0;
    for (const [k, v] of Object.entries(g.lines)) {
      if (String(v).toLowerCase() === val.toLowerCase()) {
        delete g.lines[k];
        removed++;
      }
    }
    if (!removed) {
      await reply('❌ هذا العضو مو موجود بالقائمة.');
      return true;
    }
  }

  save(db);
  await refreshMessage(message.client, g);
  await message.delete().catch(() => {});
  return true;
}

// ---------- الأمر ----------
module.exports = {
  data: new SlashCommandBuilder()
    .setName('raid-lines')
    .setDescription('إدارة لاينات الرايد (RAID LINES)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(s => s.setName('send').setDescription('إرسال رسالة الاينات')
      .addStringOption(o => o.setName('clan').setDescription('اسم الكلان').setRequired(true)))
    .addSubcommand(s => s.setName('clan').setDescription('تغيير اسم الكلان')
      .addStringOption(o => o.setName('name').setDescription('اسم الكلان').setRequired(true)))
    .addSubcommand(s => s.setName('set').setDescription('تحديد لاين')
      .addIntegerOption(o => o.setName('line').setDescription('رقم اللاين').setMinValue(1).setMaxValue(TOTAL).setRequired(true))
      .addUserOption(o => o.setName('user').setDescription('العضو (منشن)'))
      .addStringOption(o => o.setName('name').setDescription('أو اسم نصي مثل itzf18')))
    .addSubcommand(s => s.setName('clear').setDescription('تفريغ لاين')
      .addIntegerOption(o => o.setName('line').setDescription('رقم اللاين').setMinValue(1).setMaxValue(TOTAL).setRequired(true)))
    .addSubcommand(s => s.setName('reset').setDescription('تفريغ كل الاينات'))
    .addSubcommand(s => s.setName('ping').setDescription('تحديد المنشن اللي ينرسل مع الرسالة بدل everyone/here')
      .addRoleOption(o => o.setName('role').setDescription('رتبة تنمنشن'))
      .addStringOption(o => o.setName('type').setDescription('أو اختر نوع المنشن')
        .addChoices(
          { name: '@everyone', value: 'everyone' },
          { name: '@here', value: 'here' },
          { name: '@everyone + @here', value: 'both' },
          { name: 'بدون منشن', value: 'none' },
        ))),

  handleMessage,

  async execute(interaction) {
    const db = load();
    const g = getGuild(db, interaction.guildId);
    const sub = interaction.options.getSubcommand();

    if (sub === 'send') {
      g.clan = interaction.options.getString('clan');
      const msg = await interaction.channel.send({
        content: getPing(g) || undefined,
        embeds: [buildEmbed(g)],
        components: [buildButtons()],
        allowedMentions: sendMentions(g), // هنا يسوي بنك مرة وحدة عند الإرسال
      });
      g.channelId = msg.channelId;
      g.messageId = msg.id;
      save(db);
      return interaction.reply({ content: '✅ انرسلت الرسالة.', ephemeral: true });
    }

    if (sub === 'clan') {
      g.clan = interaction.options.getString('name');
      save(db);
      await refreshMessage(interaction.client, g);
      return interaction.reply({ content: `✅ اسم الكلان صار [${g.clan}]`, ephemeral: true });
    }

    if (sub === 'set') {
      const line = interaction.options.getInteger('line');
      const user = interaction.options.getUser('user');
      const name = interaction.options.getString('name');
      const val = user ? `<@${user.id}>` : name;
      if (!val) return interaction.reply({ content: '❌ حدد عضو أو اسم.', ephemeral: true });
      removeFromOtherLines(g, val, line);
      g.lines[line] = val;
      save(db);
      await refreshMessage(interaction.client, g);
      return interaction.reply({
        content: `✅ Q${String(line).padStart(2, '0')} ← ${val}`,
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'clear') {
      const line = interaction.options.getInteger('line');
      delete g.lines[line];
      save(db);
      await refreshMessage(interaction.client, g);
      return interaction.reply({ content: `✅ تفرغ Q${String(line).padStart(2, '0')}`, ephemeral: true });
    }

    if (sub === 'reset') {
      g.lines = {};
      save(db);
      await refreshMessage(interaction.client, g);
      return interaction.reply({ content: '✅ تفرغت كل الاينات.', ephemeral: true });
    }

    if (sub === 'ping') {
      const role = interaction.options.getRole('role');
      const type = interaction.options.getString('type');
      if (!role && !type) {
        return interaction.reply({ content: '❌ اختر رتبة أو نوع المنشن.', ephemeral: true });
      }
      if (role) g.ping = `<@&${role.id}>`;
      else if (type === 'everyone') g.ping = '@everyone';
      else if (type === 'here') g.ping = '@here';
      else if (type === 'both') g.ping = '@everyone @here';
      else g.ping = '';
      save(db);
      await refreshMessage(interaction.client, g);
      return interaction.reply({
        content: `✅ المنشن صار: ${g.ping || 'بدون منشن'}\n(ينطبق على الرسالة الجاية عند /raid-lines send)`,
        ephemeral: true,
        allowedMentions: { parse: [] },
      });
    }
  },

  // ---------- الأزرار ----------
  async handleComponent(interaction) {
    if (!interaction.isButton()) {
      return interaction.reply({ content: 'ℹ️ انلغت هذي النافذة. استخدم `q1 @user` و `q @user`.', ephemeral: true });
    }

    // زر: Clear All (يطلب تأكيد)
    if (interaction.customId === 'rl_clear') {
      if (!isAdmin(interaction)) {
        return interaction.reply({ content: '❌ Admins only.', ephemeral: true });
      }
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('rl_clear_yes').setLabel('Yes, clear all').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('rl_clear_no').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      );
      return interaction.reply({
        content: '⚠️ Clear **all** lines? This cannot be undone.',
        components: [row],
        ephemeral: true,
      });
    }

    if (interaction.customId === 'rl_clear_yes') {
      if (!isAdmin(interaction)) {
        return interaction.reply({ content: '❌ Admins only.', ephemeral: true });
      }
      const db = load();
      const g = getGuild(db, interaction.guildId);
      g.lines = {};
      save(db);
      await refreshMessage(interaction.client, g);
      return interaction.update({ content: '✅ All lines cleared.', components: [] });
    }

    if (interaction.customId === 'rl_clear_no') {
      return interaction.update({ content: 'Cancelled.', components: [] });
    }

    // أي زر قديم (مثل rl_edit)
    return interaction.reply({
      content: 'ℹ️ هذا الزر انلغى. استخدم `q1 @user` للإضافة و `q @user` للحذف.',
      ephemeral: true,
    });
  },
};
