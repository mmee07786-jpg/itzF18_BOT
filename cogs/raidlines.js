// cogs/raidlines.js  (discord.js v14)
const {
  SlashCommandBuilder,
  PermissionFlagsBits,
} = require('discord.js');
const fs = require('fs');
const path = require('path');

const DATA_FILE = path.join(__dirname, '..', 'data', 'raidlines.json');
const TOTAL = 40;      // عدد الاينات
const PER_BLOCK = 10;  // كل كم لاين يجي فاصل

// ---------- تخزين ----------
function load() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { return {}; }
}
function save(db) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
}
function getGuild(db, id) {
  if (!db[id]) db[id] = { clan: 'CLAN', lines: {}, channelId: null, messageId: null };
  return db[id];
}

// ---------- بناء الرسالة ----------
function buildText(g) {
  const sep = '─── ─── ─── ─── ─── ─── ─── ─── ───';
  let out = `                      🔥  RAID LINES [${g.clan}] 🔥\n\n${sep}\n\n`;
  for (let i = 1; i <= TOTAL; i++) {
    const n = String(i).padStart(2, '0');
    const v = g.lines[i];
    out += `▸ Q${n} ──${v ? ' ' + v : ''}\n`;
    if (i % PER_BLOCK === 0) out += `\n${sep}\n\n`;
  }
  out += `@everyone @here ping\n\nTell me your line if you are not listed.\n\n└────────────────────────────┘`;
  return out;
}

async function refreshMessage(client, g) {
  if (!g.channelId || !g.messageId) return false;
  try {
    const ch = await client.channels.fetch(g.channelId);
    const msg = await ch.messages.fetch(g.messageId);
    await msg.edit({
      content: buildText(g),
      components: [], // بدون أزرار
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

// ---------- أوامر !q ----------
// !q1 @user  → يحط العضو بلاين 1
// !q @user   → يشيل العضو من القائمة
async function handleMessage(message) {
  if (!message.guild || message.author.bot) return false;

  const m = message.content.trim().match(/^!q(\d{1,2})?(?:\s+([\s\S]+))?$/i);
  if (!m) return false;

  const reply = (content) =>
    message.reply({ content, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});

  if (!message.member?.permissions.has(PermissionFlagsBits.ManageGuild)) {
    await reply('❌ للإداريين فقط.');
    return true;
  }

  const db = load();
  const g = getGuild(db, message.guildId);
  if (!g.messageId) {
    await reply('❌ ما كو رسالة لاينات مرسلة. استخدم /raid-lines send أول.');
    return true;
  }

  const num = m[1] ? parseInt(m[1], 10) : null;
  const target = message.mentions.users.first();
  const val = target ? `<@${target.id}>` : parseValue(m[2] || '');

  if (!val) {
    await reply('❌ منشن العضو أو اكتب اسمه.\nمثال: `!q1 @user` أو `!q @user`');
    return true;
  }

  if (num !== null) {
    // إضافة: !q1 @user
    if (num < 1 || num > TOTAL) {
      await reply(`❌ رقم اللاين لازم من 1 إلى ${TOTAL}.`);
      return true;
    }
    g.lines[num] = val;
  } else {
    // حذف: !q @user (يشيله من كل الاينات)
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
  await message.react('✅').catch(() => {});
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
    .addSubcommand(s => s.setName('reset').setDescription('تفريغ كل الاينات')),

  handleMessage,

  async execute(interaction) {
    const db = load();
    const g = getGuild(db, interaction.guildId);
    const sub = interaction.options.getSubcommand();

    if (sub === 'send') {
      g.clan = interaction.options.getString('clan');
      const msg = await interaction.channel.send({
        content: buildText(g),
        components: [],
        allowedMentions: { parse: ['everyone'] }, // هنا يسوي بنك مرة وحدة عند الإرسال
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
      g.lines[line] = val;
      save(db);
      await refreshMessage(interaction.client, g);
      return interaction.reply({ content: `✅ Q${String(line).padStart(2, '0')} ← ${val}`, ephemeral: true });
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
  },

  // للرسائل القديمة اللي ممكن لسا بيها الزر
  async handleComponent(interaction) {
    return interaction.reply({
      content: 'ℹ️ الزر انلغى. استخدم `!q1 @user` للإضافة و `!q @user` للحذف.',
      ephemeral: true,
    });
  },
};
