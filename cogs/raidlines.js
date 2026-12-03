// cogs/raidlines.js  (discord.js v14)
const {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  EmbedBuilder,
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

function buildButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('rl_edit')
      .setLabel('تعديل الاينات')
      .setEmoji('✏️')
      .setStyle(ButtonStyle.Primary),
  );
}

async function refreshMessage(client, g) {
  if (!g.channelId || !g.messageId) return false;
  try {
    const ch = await client.channels.fetch(g.channelId);
    const msg = await ch.messages.fetch(g.messageId);
    await msg.edit({
      content: buildText(g),
      components: [buildButtons()],
      allowedMentions: { parse: [] }, // التعديل ما يسوي بنك لأحد
    });
    return true;
  } catch { return false; }
}

// تحويل المدخل: منشن <@id> أو آيدي أو اسم عادي
function parseValue(raw) {
  const v = raw.trim();
  if (!v || v === '-' ) return null;
  const m = v.match(/^<@!?(\d+)>$/);
  if (m) return `<@${m[1]}>`;
  if (/^\d{15,20}$/.test(v)) return `<@${v}>`;
  return v;
}

function isAdmin(i) {
  return i.memberPermissions?.has(PermissionFlagsBits.ManageGuild);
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

  async execute(interaction) {
    const db = load();
    const g = getGuild(db, interaction.guildId);
    const sub = interaction.options.getSubcommand();

    if (sub === 'send') {
      g.clan = interaction.options.getString('clan');
      const msg = await interaction.channel.send({
        content: buildText(g),
        components: [buildButtons()],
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

  // ---------- الأزرار والمودال ----------
  async handleComponent(interaction) {
    // زر التعديل
    if (interaction.isButton() && interaction.customId === 'rl_edit') {
      if (!isAdmin(interaction)) {
        return interaction.reply({ content: '❌ هذا الزر للإداريين فقط.', ephemeral: true });
      }
      const db = load();
      const g = getGuild(db, interaction.guildId);

      // ايمد بالاينات الحالية + المودال يفتح للتعديل
      const modal = new ModalBuilder().setCustomId('rl_modal').setTitle('تعديل الاينات');
      const current = Object.entries(g.lines)
        .sort((a, b) => a[0] - b[0])
        .map(([k, v]) => `${k} ${v}`)
        .join('\n')
        .slice(0, 4000);
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('lines')
            .setLabel('رقم اللاين + اسم أو منشن (سطر لكل لاين)')
            .setPlaceholder('1 @user\n4 mmee077\n2 -   (- يعني تفريغ)')
            .setStyle(TextInputStyle.Paragraph)
            .setValue(current)
            .setRequired(false),
        ),
      );
      return interaction.showModal(modal);
    }

    // استلام المودال
    if (interaction.isModalSubmit() && interaction.customId === 'rl_modal') {
      if (!isAdmin(interaction)) {
        return interaction.reply({ content: '❌ للإداريين فقط.', ephemeral: true });
      }
      const db = load();
      const g = getGuild(db, interaction.guildId);
      const text = interaction.fields.getTextInputValue('lines');

      const newLines = {};
      const errors = [];
      for (const row of text.split('\n')) {
        if (!row.trim()) continue;
        const m = row.trim().match(/^(\d{1,2})\s+(.+)$/) || row.trim().match(/^(\d{1,2})$/);
        if (!m) { errors.push(row); continue; }
        const n = parseInt(m[1], 10);
        if (n < 1 || n > TOTAL) { errors.push(row); continue; }
        const v = parseValue(m[2] || '');
        if (v) newLines[n] = v;
      }
      g.lines = newLines;
      save(db);
      await refreshMessage(interaction.client, g);

      const embed = new EmbedBuilder()
        .setColor(0xff5500)
        .setTitle(`🔥 RAID LINES [${g.clan}]`)
        .setDescription(
          Object.keys(newLines).length
            ? Object.entries(newLines).sort((a, b) => a[0] - b[0])
                .map(([k, v]) => `▸ **Q${String(k).padStart(2, '0')}** ── ${v}`).join('\n')
            : 'ماكو لاينات.',
        )
        .setFooter({ text: errors.length ? `سطور ما انفهمت: ${errors.length}` : 'تم التحديث ✅' });
      return interaction.reply({ embeds: [embed], ephemeral: true });
    }
  },
};
