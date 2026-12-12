const { SlashCommandBuilder, PermissionFlagsBits, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType } = require('discord.js');
const fs = require('fs');
const path = require('path');
const idModule = require('./id.js');

const DATA_FILE = path.join(__dirname, '../raid_data.json');
const EMBED_COLOR = 0x8B0000;
const GIF_BANNER_URL = "https://cdn.discordapp.com/attachments/1479214156560466045/1542918296322572338/Comp1-ezgif.com-crop-2.gif?ex=6aa4c663&is=6aa374e3&hm=4b16c8a711658887aa9f018379775fff77ef8c176114498832a5a3dc10e5b8eb&";

const OWNER_ID = "1107355943408259112";
const BYPASS_IDS = new Set([OWNER_ID, "1182323811341840447"]);

// ✅ اليوزرات المسموح لها تتحكم بأمر /raid-add وأمر /raid-record
const CONTROL_IDS = new Set([
    "1182323811341840447",
    "1032299920947941497",
    "1222937210366464000",
    "1107355943408259112"
]);

// ✅ اليوزرات المسموح لها تستخدم /raid-record (تعديل Wins / Losses / Peace / Total)
// الأونر + البايباس + CONTROL_IDS مسموحين تلقائياً، ضيف الـ IDs الباقية هنا:
const RECORD_EXTRA_IDS = [
    // "ضع_الايدي_هنا",
];
const RECORD_IDS = new Set([...BYPASS_IDS, ...CONTROL_IDS, ...RECORD_EXTRA_IDS]);

// ✅ اليوزرات المسموح لها تستخدم /raid-add (إضافة / خصم رايدات)
const RAID_ADD_IDS = new Set([...BYPASS_IDS, ...CONTROL_IDS]);

const adminCooldows = new Map();
const pendingRaids = new Map(); // بيانات النافذة الأولى بانتظار النافذة الثانية

function newGuildData() {
    return {
        raider_stats: {}, win_streak: 0, roblox_users: {}, member_countries: {}, custom_avatars: {}, blacklist: [], top_roles: {},
        record: { wins: 0, losses: 0, peace: 0, total: 0 }
    };
}

// ✅ يضمن وجود سجل الرايدات (wins / losses / peace / total) كأرقام صحيحة
function ensureRecord(g) {
    if (!g.record || typeof g.record !== 'object') g.record = {};
    for (const k of ['wins', 'losses', 'peace', 'total']) {
        if (typeof g.record[k] !== 'number' || isNaN(g.record[k])) g.record[k] = 0;
    }
    return g.record;
}

function loadRaidData() {
    if (fs.existsSync(DATA_FILE)) {
        try {
            const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
            for (const g in d) {
                if (typeof d[g] === 'object' && d[g] !== null) {
                    if (!d[g].roblox_users) d[g].roblox_users = {};
                    if (!d[g].member_countries) d[g].member_countries = {};
                    if (!d[g].custom_avatars) d[g].custom_avatars = {};
                    if (!d[g].blacklist) d[g].blacklist = [];
                    if (!d[g].top_roles) d[g].top_roles = {};
                    ensureRecord(d[g]);
                }
            }
            return d;
        } catch (e) {
            return {};
        }
    }
    return {};
}

function saveRaidData(d) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 4), 'utf8');
}

// ⏳ الثواني المتبقية على الكولداون (0 = ما في كولداون)
function getCooldownRemaining(gid) {
    const now = Date.now() / 1000;
    const cd = 3 * 3600;
    if (adminCooldows.has(gid)) {
        const passed = now - adminCooldows.get(gid);
        if (passed < cd) return Math.floor(cd - passed);
    }
    return 0;
}

// ✅ نص رسالة RAID RECORD
function buildRecordContent(rec) {
    return `◄══════════《 𝐑𝐀𝐈𝐃 𝐑𝐄𝐂𝐎𝐑𝐃 》══════════►\n\n` +
        `╭─〔 𝐖𝐈𝐍𝐒 〕─╮\n╰➤ ${rec.wins}\n\n` +
        `╭─〔 𝐋𝐎𝐒𝐒𝐄𝐒 〕─╮\n╰➤ ${rec.losses}\n\n` +
        `╭─〔 𝐓𝐎𝐓𝐀𝐋 𝐑𝐀𝐈𝐃𝐒 〕─╮\n╰➤ ${rec.total}\n\n` +
        `╭─〔 𝐏𝐄𝐀𝐂𝐄 〕─╮\n╰➤ ${rec.peace}\n\n` +
        `@here`;
}

// ✅ يحول top_roles (توب -> رتبة) إلى نص مختصر: الرتبة ← من توب X إلى توب Y
function describeTopRoles(g) {
    const byRole = new Map();
    for (const [num, roleId] of Object.entries(g.top_roles || {})) {
        if (!byRole.has(roleId)) byRole.set(roleId, []);
        byRole.get(roleId).push(parseInt(num, 10));
    }
    const lines = [];
    for (const [roleId, nums] of byRole) {
        nums.sort((a, b) => a - b);
        const ranges = [];
        let start = nums[0], prev = nums[0];
        for (let i = 1; i <= nums.length; i++) {
            if (i < nums.length && nums[i] === prev + 1) { prev = nums[i]; continue; }
            ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
            start = nums[i]; prev = nums[i];
        }
        lines.push(`<@&${roleId}> ← توب ${ranges.join(' و ')}`);
    }
    return lines.join('\n');
}

class RobloxTopAvatarModal extends ModalBuilder {
    constructor() {
        super();
        this.setTitle("🖼️ | تعيين صورة توب روبلوكس").setCustomId("roblox_top_avatar_modal");

        const topPosition = new TextInputBuilder()
            .setCustomId("top_position")
            .setLabel("رقم التوب المراد تغييره (من 1 إلى 20)")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder("مثال: 1");

        const avatarLink = new TextInputBuilder()
            .setCustomId("avatar_link")
            .setLabel("رابط الصورة أو يوزر/إيدي روبلوكس")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder("مثال: رابط مباشر أو يوزر روبلوكس");

        this.addComponents(new ActionRowBuilder().addComponents(topPosition), new ActionRowBuilder().addComponents(avatarLink));
    }
}

// النافذة الأولى (النتائج الأساسية للرايد)
class RaidEndInfoModal extends ModalBuilder {
    constructor() {
        super();
        this.setTitle("🏁 | Conclude Raid & Record Results").setCustomId("raid_end_info_modal");

        const raidNumber = new TextInputBuilder().setCustomId("raid_number").setLabel("RAID Number").setStyle(TextInputStyle.Short).setRequired(true);
        const enemy = new TextInputBuilder().setCustomId("enemy").setLabel("ENEMY").setStyle(TextInputStyle.Short).setRequired(true);
        const ally = new TextInputBuilder().setCustomId("ally").setLabel("ALLY").setStyle(TextInputStyle.Short).setRequired(true);
        const duration = new TextInputBuilder().setCustomId("duration").setLabel("DURATION").setStyle(TextInputStyle.Short).setRequired(true);
        const statusReason = new TextInputBuilder().setCustomId("status_reason").setLabel("STATUS").setStyle(TextInputStyle.Short).setRequired(true);

        this.addComponents(
            new ActionRowBuilder().addComponents(raidNumber),
            new ActionRowBuilder().addComponents(enemy),
            new ActionRowBuilder().addComponents(ally),
            new ActionRowBuilder().addComponents(duration),
            new ActionRowBuilder().addComponents(statusReason)
        );
    }
}

// النافذة الثانية (RAID MANAGED BY + MVPS + SUPER MVPS + Note + الإثبات)
class RaidSubmitModal extends ModalBuilder {
    constructor() {
        super();
        this.setTitle("👥 | MVPs & Notes").setCustomId("raid_submit_modal");

        const managedBy = new TextInputBuilder()
            .setCustomId("managed_by")
            .setLabel("RAID MANAGED BY (منشن) - فارغ = أنت")
            .setStyle(TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(200);

        const mvpsInput = new TextInputBuilder()
            .setCustomId("mvps_input")
            .setLabel("MVPs / SWAPS (LINE + منشن لكل سطر)")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(1200)
            .setPlaceholder("Q01 @user\nQ02 @user");

        const superMvps = new TextInputBuilder()
            .setCustomId("super_mvps")
            .setLabel("SUPER MVPs (منشن)")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(500);

        const noteInput = new TextInputBuilder()
            .setCustomId("note_input")
            .setLabel("Note")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(600);

        const mediaLinks = new TextInputBuilder()
            .setCustomId("media_links")
            .setLabel("Media Link (رابط الصورة / Proof)")
            .setStyle(TextInputStyle.Short)
            .setRequired(false);

        this.addComponents(
            new ActionRowBuilder().addComponents(managedBy),
            new ActionRowBuilder().addComponents(mvpsInput),
            new ActionRowBuilder().addComponents(superMvps),
            new ActionRowBuilder().addComponents(noteInput),
            new ActionRowBuilder().addComponents(mediaLinks)
        );
    }
}

module.exports = {
    RaidSubmitModal,
    RaidEndInfoModal,

    async handleRobloxTopAvatarSubmit(interaction) {
        const posVal = interaction.fields.getTextInputValue("top_position").trim();
        if (!/^\d+$/.test(posVal)) {
            await interaction.reply({ content: "❌ | يرجى كتابة رقم توب صحيح بين 1 و 20!", ephemeral: true });
            return;
        }
        const num = parseInt(posVal, 10);
        if (num < 1 || num > 20) {
            await interaction.reply({ content: "❌ | التوبات محددة من 1 إلى 20 فقط!", ephemeral: true });
            return;
        }

        const val = interaction.fields.getTextInputValue("avatar_link").trim();
        let link = val;
        if (!val.startsWith("http")) {
            if (/^\d+$/.test(val)) {
                link = `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${val}&size=420x420&format=Png&isCircular=false`;
            } else {
                link = `https://www.roblox.com/headshot-thumbnail/image?username=${val}&width=420&height=420&format=png`;
            }
        }

        const gid = interaction.guildId;
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();
        data[gid].custom_avatars[num.toString()] = link;
        saveRaidData(data);

        await interaction.reply({ content: `✅ | تم تعيين وتحديث صورة التوب رقم \`${num}\` بنجاح وتطبيقها تلقائياً على اللوحة!`, ephemeral: true });
    },

    // الخطوة 1: استلام النافذة الأولى وإرسال زر "متابعة"
    async handleRaidInfoSubmit(interaction) {
        pendingRaids.set(interaction.user.id, {
            rn: interaction.fields.getTextInputValue("raid_number"),
            en: interaction.fields.getTextInputValue("enemy"),
            al: interaction.fields.getTextInputValue("ally"),
            dur: interaction.fields.getTextInputValue("duration"),
            st: interaction.fields.getTextInputValue("status_reason"),
            ts: Date.now()
        });

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder()
                .setCustomId("raid_continue_btn")
                .setLabel("متابعة (MANAGED BY / MVPs / Note)")
                .setEmoji("➡️")
                .setStyle(ButtonStyle.Primary)
        );

        await interaction.reply({
            content: "✅ | تم حفظ المعلومات الأساسية. اضغط الزر لإكمال باقي الرسالة (خلال 10 دقائق):",
            components: [row],
            ephemeral: true
        });
    },

    // الخطوة 2: الضغط على الزر يفتح النافذة الثانية
    async handleRaidContinueButton(interaction) {
        const pending = pendingRaids.get(interaction.user.id);
        if (!pending || Date.now() - pending.ts > 10 * 60 * 1000) {
            pendingRaids.delete(interaction.user.id);
            await interaction.reply({ content: "❌ | انتهت المدة، اكتب /end-raid من جديد.", ephemeral: true });
            return;
        }
        await interaction.showModal(new RaidSubmitModal());
    },

    // الخطوة 3: استلام النافذة الثانية ونشر التقرير
    async handleRaidSubmitModal(interaction) {
        const pending = pendingRaids.get(interaction.user.id);
        if (!pending) {
            await interaction.reply({ content: "❌ | ما لقيت بيانات الرايد، اكتب /end-raid من جديد.", ephemeral: true });
            return;
        }
        pendingRaids.delete(interaction.user.id);
        const { rn, en, al, dur, st } = pending;

        await interaction.deferReply({ ephemeral: true });
        const gid = interaction.guildId;
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        data[gid].win_streak = (data[gid].win_streak || 0) + 1;

        // ✅ سجل الرايدات: فوز جديد + زيادة التوتل
        const rec = ensureRecord(data[gid]);
        rec.wins += 1;
        rec.total += 1;

        const managedBy = (interaction.fields.getTextInputValue("managed_by") || "").trim() || interaction.user.toString();
        const mvpsText = interaction.fields.getTextInputValue("mvps_input");
        const superText = (interaction.fields.getTextInputValue("super_mvps") || "").trim();
        const noteText = (interaction.fields.getTextInputValue("note_input") || "").trim();
        const mediaText = interaction.fields.getTextInputValue("media_links");

        // نحسب النقاط لكل شخص منشنوه بالـ MVPs أو الـ SUPER MVPs (مرة وحدة لكل شخص)
        const mentionRe = /<@!?(\d+)>/g;
        const uids = [...new Set([
            ...[...mvpsText.matchAll(mentionRe)].map(m => m[1]),
            ...[...superText.matchAll(mentionRe)].map(m => m[1])
        ])];
        const blacklist = data[gid].blacklist || [];
        const statsCog = interaction.client.memberStatsCog;

        for (const uid of uids) {
            if (blacklist.includes(uid)) continue;
            const currentRaids = (data[gid].raider_stats[uid] || 0) + 1;
            data[gid].raider_stats[uid] = currentRaids;

            if (statsCog && typeof statsCog.processMemberRaidUpdate === 'function') {
                const memberObj = await interaction.guild.members.fetch(uid).catch(() => null);
                if (memberObj) {
                    await statsCog.processMemberRaidUpdate(interaction.guild, memberObj, currentRaids);
                }
            }
        }

        // ✅ تحديث ستريك الرايد للمشاركين
        idModule.recordRaidStreak(data[gid], uids.filter(u => !blacklist.includes(u)));

        saveRaidData(data);

        const content =
            `╭─〔 𝐒𝐂𝐎𝐑𝐄 〕─╮\n\n\n` +
            `𝐑𝐀𝐈𝐃:\n╰➤ ${rn}\n\n` +
            `𝐄𝐍𝐄𝐌𝐘:\n╰➤ ${en}\n\n` +
            `𝐀𝐋𝐋𝐘:\n╰➤ ${al}\n\n` +
            `𝐃𝐔𝐑𝐀𝐓𝐈𝐎𝐍:\n╰➤ ${dur}\n\n` +
            `𝐒𝐓𝐀𝐓𝐔𝐒:\n╰➤ ${st}\n\n` +
            `#   RAID MANGED BY:\n╰➤ ${managedBy}\n\n\n` +
            `𝐌𝐕𝐏𝐒:/**LINE mvps/swaps**\n╰➤ ${mvpsText}\n\n\n` +
            `#    SUPER 𝐌𝐕𝐏𝐒 :\n╰➤ ${superText || "—"}\n\n` +
            `𝐍𝐨𝐭𝐞 : ${noteText || "—"}\n\n` +
            `**AND ALL IN THE SS**\n` +
            `╰────────────────╯`;

        let imgUrl = GIF_BANNER_URL;
        const mval = mediaText ? mediaText.trim() : "";
        if (mval && mval.toLowerCase() !== "skip") {
            const urls = mval.match(/https?:\/\/[^\s]+/g);
            if (urls && urls.length > 0) imgUrl = urls[0];
        }

        const emb = new EmbedBuilder().setColor(EMBED_COLOR).setDescription(content.slice(0, 4096));
        emb.setImage(imgUrl);
        emb.setFooter({ text: `Ended by ${interaction.user.tag} | VLX` });

        await interaction.channel.send({ content: "🏁 **Raid Report:**", embeds: [emb] });
        await interaction.editReply({ content: "✅ | تم تسجيل الرايد وإضافة النقاط وتحديث اللوحات بنجاح تام!" });

        // ✅ تحديث رسالة RAID RECORD
        try {
            await module.exports.updateRecordBoard(interaction.client, gid, interaction.guild);
        } catch (e) {
            console.error("خطأ في تحديث RAID RECORD:", e);
        }

        await module.exports.updateAllTops(interaction.client, gid, interaction.guild);
    },

    setTop10ChannelCommand: new SlashCommandBuilder()
        .setName('set-top10-channel')
        .setDescription('تعيين قناة توب 10 الأسبوعية')
        .addChannelOption(o => o.setName('channel').setDescription('قناة توب 10').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    setTop20ChannelCommand: new SlashCommandBuilder()
        .setName('set-top20-channel')
        .setDescription('تعيين قناة توب من 11 إلى 20 الأسبوعية')
        .addChannelOption(o => o.setName('channel').setDescription('قناة توب 20').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    avatarRobloxTopCommand: new SlashCommandBuilder()
        .setName('avatar-roblox-top')
        .setDescription('تعيين صورة أو سكن أفتار لروبلوكس لتوب معين تلقائياً')
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    setCountryCommand: new SlashCommandBuilder()
        .setName('set-country')
        .setDescription('تحديد دولة العضو')
        .addUserOption(o => o.setName('member').setDescription('العضو').setRequired(true))
        .addStringOption(o => o.setName('country_value').setDescription('اسم الدولة').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    endRaidCommand: new SlashCommandBuilder()
        .setName('end-raid')
        .setDescription('إنهاء الرايد وتسجيل النتائج'),

    setRobloxCommand: new SlashCommandBuilder()
        .setName('set-roblox')
        .setDescription('ربط يوزر روبلوكس الخاص بك')
        .addStringOption(o => o.setName('username').setDescription('يوزر روبلوكس').setRequired(true)),

    setRobloxUserCommand: new SlashCommandBuilder()
        .setName('set-roblox-user')
        .setDescription('ربط يوزر روبلوكس لعضو آخر (للإدارة)')
        .addUserOption(o => o.setName('member').setDescription('العضو').setRequired(true))
        .addStringOption(o => o.setName('username').setDescription('يوزر روبلوكس').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    syncCommandsCommand: new SlashCommandBuilder()
        .setName('sync')
        .setDescription('مزامنة الأوامر يدوياً'),

    raidMentionsCommand: new SlashCommandBuilder()
        .setName('raid-mentions')
        .setDescription('نشر قائمة المنشنات للرايد')
        .addStringOption(o => o.setName('mentions_content').setDescription('المنشنات').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    raidListCommand: new SlashCommandBuilder()
        .setName('raid-list')
        .setDescription('عرض أكثر 50 عضواً مشاركاً في الرايدات كـ Embed'),

    // ✅ بدون setDefaultMemberPermissions عشان اليوزرات المحددة (CONTROL_IDS) تقدر تشوفه وتستخدمه
    // الفحص يتم داخل handleRaidAdd
    raidAddCommand: new SlashCommandBuilder()
        .setName('raid-add')
        .setDescription('إضافة أو خصم عدد الرايدات لعضو معين')
        .addUserOption(o => o.setName('member').setDescription('العضو').setRequired(true))
        .addIntegerOption(o => o.setName('amount').setDescription('الكمية').setRequired(true)),

    raidSetCommand: new SlashCommandBuilder()
        .setName('raid-set')
        .setDescription('تعيين عدد الرايدات المباشر لعضو معين')
        .addUserOption(o => o.setName('member').setDescription('العضو').setRequired(true))
        .addIntegerOption(o => o.setName('amount').setDescription('الكمية').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    setAvatarRemoveCommand: new SlashCommandBuilder()
        .setName('set-avatar-remove')
        .setDescription('حذف الصورة المخصصة للتوب معين وإزالتها')
        .addIntegerOption(o => o.setName('top_number').setDescription('رقم التوب').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    raidResetCommand: new SlashCommandBuilder()
        .setName('raid-reset')
        .setDescription('تصفير النقاط')
        .addUserOption(o => o.setName('member').setDescription('العضو (اختياري)').setRequired(false))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    // ✅ أوامر رتب التوب (index.js يسجلها تلقائياً من هنا)
    // الاستخدام: /set-top-role from_top:11 to_top:20 role:@Top Player
    setTopRoleCommand: new SlashCommandBuilder()
        .setName('set-top-role')
        .setDescription('تعيين رتبة لمجموعة توبات (من توب .. إلى توب ..) وتنعطى تلقائياً')
        .addIntegerOption(o => o.setName('from_top').setDescription('من توب (مثال: 11)').setRequired(true).setMinValue(1).setMaxValue(20))
        .addIntegerOption(o => o.setName('to_top').setDescription('إلى توب (مثال: 20)').setRequired(true).setMinValue(1).setMaxValue(20))
        .addRoleOption(o => o.setName('role').setDescription('الرتبة اللي تنعطى لهذي التوبات').setRequired(true))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    removeTopRoleCommand: new SlashCommandBuilder()
        .setName('remove-top-role')
        .setDescription('إزالة رتبة من توب أو مجموعة توبات')
        .addIntegerOption(o => o.setName('from_top').setDescription('من توب').setRequired(true).setMinValue(1).setMaxValue(20))
        .addIntegerOption(o => o.setName('to_top').setDescription('إلى توب (فارغ = نفس توب البداية)').setRequired(false).setMinValue(1).setMaxValue(20))
        .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

    // ✅ أوامر RAID RECORD
    setRecordChannelCommand: new SlashCommandBuilder()
        .setName('set-record-channel')
        .setDescription('تحديد روم رسالة RAID RECORD (سجل الفوز والخسارة)')
        .addChannelOption(o => o.setName('channel').setDescription('الروم').setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)),

    raidRecordCommand: new SlashCommandBuilder()
        .setName('raid-record')
        .setDescription('التحكم بأرقام RAID RECORD (بدون خيارات = عرض الأرقام الحالية)')
        .addIntegerOption(o => o.setName('wins').setDescription('عدد الفوز').setRequired(false).setMinValue(0))
        .addIntegerOption(o => o.setName('losses').setDescription('عدد الخسارة').setRequired(false).setMinValue(0))
        .addIntegerOption(o => o.setName('peace').setDescription('عدد البيس').setRequired(false).setMinValue(0))
        .addIntegerOption(o => o.setName('total').setDescription('التوتل رايدز').setRequired(false).setMinValue(0)),

    // ✅ تحديث (أو إرسال) رسالة RAID RECORD في الروم المحدد
    async updateRecordBoard(client, gid, guild) {
        const data = loadRaidData();
        const g = data[gid];
        if (!g || !g.record_channel_id) return { ok: false, reason: 'no_channel' };

        const channel = guild.channels.cache.get(g.record_channel_id) || await guild.channels.fetch(g.record_channel_id).catch(() => null);
        if (!channel) return { ok: false, reason: 'bad_channel' };

        const content = buildRecordContent(ensureRecord(g));
        const allowedMentions = { parse: ['everyone'] };

        if (g.record_message_id) {
            const msg = await channel.messages.fetch(g.record_message_id).catch(() => null);
            if (msg) {
                try {
                    await msg.edit({ content, allowedMentions });
                    return { ok: true };
                } catch (e) {
                    console.error("فشل تعديل رسالة RAID RECORD، راح أرسل وحدة جديدة:", e.message);
                }
            }
        }

        try {
            const newMsg = await channel.send({ content, allowedMentions });
            g.record_message_id = newMsg.id;
            saveRaidData(data);
            return { ok: true };
        } catch (e) {
            console.error("فشل إرسال رسالة RAID RECORD:", e.message);
            return { ok: false, reason: 'send_failed' };
        }
    },

    async handleSetRecordChannel(interaction) {
        if (!RECORD_IDS.has(interaction.user.id) && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        await interaction.deferReply({ ephemeral: true });

        const gid = interaction.guildId;
        const channel = interaction.options.getChannel('channel');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();
        ensureRecord(data[gid]);

        data[gid].record_channel_id = channel.id;
        delete data[gid].record_message_id; // رسالة جديدة بالروم الجديد
        saveRaidData(data);

        const r = await module.exports.updateRecordBoard(interaction.client, gid, interaction.guild);
        if (r.ok) {
            await interaction.editReply({ content: `✅ | تم تعيين روم RAID RECORD إلى ${channel} وإرسال الرسالة.` });
        } else {
            await interaction.editReply({ content: `⚠️ | تم حفظ الروم ${channel} لكن ما قدرت أرسل الرسالة (تأكد من صلاحيات البوت بالروم).` });
        }
    },

    async handleRaidRecord(interaction) {
        if (!RECORD_IDS.has(interaction.user.id)) {
            await interaction.reply({ content: "❌ | هذا الأمر مخصص لأشخاص معينين فقط!", ephemeral: true });
            return;
        }
        await interaction.deferReply({ ephemeral: true });

        const gid = interaction.guildId;
        const wins = interaction.options.getInteger('wins');
        const losses = interaction.options.getInteger('losses');
        const peace = interaction.options.getInteger('peace');
        const total = interaction.options.getInteger('total');

        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();
        const rec = ensureRecord(data[gid]);

        // بدون خيارات = عرض فقط
        if (wins === null && losses === null && peace === null && total === null) {
            await interaction.editReply({
                content: `📊 | **RAID RECORD الحالي:**\n🏆 Wins: \`${rec.wins}\`\n💀 Losses: \`${rec.losses}\`\n🕊️ Peace: \`${rec.peace}\`\n🔢 Total: \`${rec.total}\``
            });
            return;
        }

        if (wins !== null) rec.wins = wins;
        if (losses !== null) rec.losses = losses;
        if (peace !== null) rec.peace = peace;
        if (total !== null) rec.total = total;
        saveRaidData(data);

        const r = await module.exports.updateRecordBoard(interaction.client, gid, interaction.guild);
        let text = `✅ | تم التحديث:\n🏆 Wins: \`${rec.wins}\`\n💀 Losses: \`${rec.losses}\`\n🕊️ Peace: \`${rec.peace}\`\n🔢 Total: \`${rec.total}\``;
        if (!r.ok) {
            text += r.reason === 'no_channel'
                ? "\n⚠️ | ما في روم محدد للرسالة، استخدم `/set-record-channel`."
                : "\n⚠️ | ما قدرت أحدّث الرسالة (تأكد من الروم وصلاحيات البوت).";
        }
        await interaction.editReply({ content: text });
    },

    // ✅ أزرار نتيجة الرايد: WIN / PEACE / LOSS
    async handleRaidResultButton(interaction) {
        const isBypass = BYPASS_IDS.has(interaction.user.id);
        if (!isBypass && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }

        const result = interaction.customId.replace('raid_result_', '');
        if (!['win', 'loss', 'peace'].includes(result)) return;

        const gid = interaction.guildId;

        if (!isBypass) {
            const rem = getCooldownRemaining(gid);
            if (rem > 0) {
                await interaction.reply({ content: `⏳ انتظر \`${Math.floor(rem / 3600)}س و ${Math.floor((rem % 3600) / 60)}د\``, ephemeral: true });
                return;
            }
            adminCooldows.set(gid, Date.now() / 1000);
        }

        // WIN: يكمل النظام القديم (نافذة السكور) - الفوز يُسجّل عند نشر التقرير
        if (result === 'win') {
            await interaction.showModal(new RaidEndInfoModal());
            return;
        }

        // LOSS / PEACE: تحديث السجل فقط بدون تقرير سكور
        await interaction.deferUpdate();

        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();
        const rec = ensureRecord(data[gid]);

        if (result === 'loss') {
            rec.losses += 1;
            rec.total += 1;
            data[gid].win_streak = 0; // الخسارة تكسر ستريك الفوز
        } else {
            rec.peace += 1;
        }
        saveRaidData(data);

        const r = await module.exports.updateRecordBoard(interaction.client, gid, interaction.guild);

        let text = result === 'loss'
            ? "✅ | تم تسجيل **LOSS** وتحديث RAID RECORD."
            : "✅ | تم تسجيل **PEACE** وتحديث RAID RECORD.";
        if (!r.ok) {
            text += r.reason === 'no_channel'
                ? "\n⚠️ | ما في روم محدد للرسالة، استخدم `/set-record-channel`."
                : "\n⚠️ | ما قدرت أحدّث الرسالة (تأكد من الروم وصلاحيات البوت).";
        }
        await interaction.editReply({ content: text, components: [] });
    },

    // ✅ /set-top-role from_top to_top role
    // مثال: from_top=11 to_top=20 role=Top Player  |  from_top=1 to_top=10 role=Super Player
    // لو كتب الرقمين معكوسين (من 20 إلى 11) يصححهم البوت تلقائياً
    async handleSetTopRole(interaction) {
        if (!BYPASS_IDS.has(interaction.user.id) && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const gid = interaction.guildId;
        let from = interaction.options.getInteger('from_top');
        let to = interaction.options.getInteger('to_top');
        if (from > to) [from, to] = [to, from];
        const role = interaction.options.getRole('role');

        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();
        if (!data[gid].top_roles) data[gid].top_roles = {};

        // نحفظ الرتب القديمة عشان لو صارت بلا توبات ننشلها من أصحابها
        const previousRoles = new Set(Object.values(data[gid].top_roles));
        for (let n = from; n <= to; n++) data[gid].top_roles[n.toString()] = role.id;
        saveRaidData(data);

        let warn = '';
        const me = interaction.guild.members.me;
        if (role.managed || (me && role.position >= me.roles.highest.position)) {
            warn = "\n⚠️ | هذي الرتبة أعلى من رتبة البوت (أو رتبة بوت)، ما راح يقدر يعطيها. ارفع رتبة البوت فوقها.";
        }

        await interaction.reply({
            content: `✅ | تم تعيين ${role} للتوبات من \`${from}\` إلى \`${to}\` (${to - from + 1} توب)\nراح تنعطى وتنشال تلقائياً مع كل تحديث للرايدات.\n\n📋 **الإعدادات الحالية:**\n${describeTopRoles(data[gid])}${warn}`,
            ephemeral: true,
            allowedMentions: { parse: [] }
        });
        await module.exports.syncTopRoles(interaction.guild).catch(e => console.error("خطأ في syncTopRoles:", e));
        await module.exports.cleanOrphanRoles(interaction.guild, previousRoles).catch(e => console.error("خطأ في cleanOrphanRoles:", e));
    },

    // ✅ /remove-top-role from_top [to_top]
    async handleRemoveTopRole(interaction) {
        if (!BYPASS_IDS.has(interaction.user.id) && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const gid = interaction.guildId;
        let from = interaction.options.getInteger('from_top');
        let to = interaction.options.getInteger('to_top');
        if (to === null || to === undefined) to = from;
        if (from > to) [from, to] = [to, from];

        const data = loadRaidData();
        const roles = (data[gid] && data[gid].top_roles) || {};
        const removed = [];
        const affected = new Set();
        for (let n = from; n <= to; n++) {
            const key = n.toString();
            if (roles[key]) {
                affected.add(roles[key]);
                delete roles[key];
                removed.push(n);
            }
        }

        if (!removed.length) {
            await interaction.reply({ content: `❌ | ما في رتبة مسجلة للتوبات من \`${from}\` إلى \`${to}\`.`, ephemeral: true });
            return;
        }
        saveRaidData(data);

        await interaction.deferReply({ ephemeral: true });
        await module.exports.syncTopRoles(interaction.guild).catch(e => console.error("خطأ في syncTopRoles:", e));
        await module.exports.cleanOrphanRoles(interaction.guild, affected).catch(e => console.error("خطأ في cleanOrphanRoles:", e));

        const left = describeTopRoles(data[gid]);
        await interaction.editReply({
            content: `✅ | تم إزالة الرتب من التوبات: \`${removed.join(', ')}\`` + (left ? `\n\n📋 **المتبقي:**\n${left}` : ''),
            allowedMentions: { parse: [] }
        });
    },

    // يعطي الرتبة لأصحاب التوبات المحددة ويشيلها من غيرهم
    // (الرتبة الواحدة ممكن تغطي عدة توبات، فنحسب أصحابها كلهم مرة وحدة)
    async syncTopRoles(guild) {
        const data = loadRaidData();
        const g = data[guild.id];
        if (!g || !g.top_roles || Object.keys(g.top_roles).length === 0) return;

        const blacklist = g.blacklist || [];
        const sorted = Object.entries(g.raider_stats || {})
            .filter(([u, c]) => !blacklist.includes(u) && c > 0)
            .sort((a, b) => b[1] - a[1]);

        // رتبة -> مجموعة الأعضاء اللي لازم تكون عندهم
        const wanted = new Map();
        for (const [num, roleId] of Object.entries(g.top_roles)) {
            if (!wanted.has(roleId)) wanted.set(roleId, new Set());
            const entry = sorted[parseInt(num, 10) - 1];
            if (entry) wanted.get(roleId).add(entry[0]);
        }

        await guild.members.fetch().catch(() => {});

        for (const [roleId, targets] of wanted) {
            const role = guild.roles.cache.get(roleId);
            if (!role) continue;

            for (const m of role.members.values()) {
                if (!targets.has(m.id)) await m.roles.remove(role).catch(() => {});
            }
            for (const uid of targets) {
                const member = guild.members.cache.get(uid) || await guild.members.fetch(uid).catch(() => null);
                if (member && !member.roles.cache.has(roleId)) {
                    await member.roles.add(role).catch(() => {});
                }
            }
        }
    },

    // ينشل الرتب اللي ما عادت مربوطة بأي توب (بعد تغيير أو إزالة)
    async cleanOrphanRoles(guild, roleIds) {
        const data = loadRaidData();
        const used = new Set(Object.values((data[guild.id] && data[guild.id].top_roles) || {}));
        const orphans = [...roleIds].filter(id => !used.has(id));
        if (!orphans.length) return;

        await guild.members.fetch().catch(() => {});
        for (const id of orphans) {
            const role = guild.roles.cache.get(id);
            if (!role) continue;
            for (const m of role.members.values()) {
                await m.roles.remove(role).catch(() => {});
            }
        }
    },

    async updateSingleBoard(client, gid, guild, startIdx, endIdx, channelKey, msgKey) {
        const data = loadRaidData();
        if (!data[gid]) return;
        const gData = data[gid];
        const channelId = gData[channelKey];
        if (!channelId) return;
        const channel = guild.channels.cache.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
        if (!channel) return;

        const stats = gData.raider_stats || {};
        const blacklist = gData.blacklist || [];
        const cdict = gData.member_countries || {};
        const robDict = gData.roblox_users || {};
        const customAvs = gData.custom_avatars || {};

        const filtered = Object.entries(stats).filter(([u, c]) => !blacklist.includes(u) && c > 0);
        const sortedTop = filtered.sort((a, b) => b[1] - a[1]);
        const sliceTop = sortedTop.slice(startIdx, endIdx);

        if (sliceTop.length === 0) return;

        const embeds = [];
        for (let idx = 0; idx < sliceTop.length; idx++) {
            const [uid, cnt] = sliceTop[idx];
            const i = startIdx + idx + 1;
            const member = guild.members.cache.get(uid) || client.users.cache.get(uid);
            const memberMention = member ? member.toString() : `<@${uid}>`;

            const cou = cdict[uid] || "—";
            const robUser = robDict[uid] || "—";

            const textDesc = `╔══『 TOP ${i} 』══╗\n│  | ${memberMention} |\n│  <<< • ${robUser} • >>>\n│  \n│  Country: ${cou}\n│  —\n│  Raids Joined: ${cnt}`;
            const emb = new EmbedBuilder().setColor(EMBED_COLOR).setDescription(textDesc);

            if (customAvs[i.toString()]) {
                emb.setThumbnail(customAvs[i.toString()]);
            } else if (robUser !== "—") {
                const thumbUrl = /^\d+$/.test(robUser)
                    ? `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${robUser}&size=420x420&format=Png&isCircular=false`
                    : `https://www.roblox.com/headshot-thumbnail/image?username=${robUser}&width=420&height=420&format=png`;
                emb.setThumbnail(thumbUrl);
            }

            emb.setImage(GIF_BANNER_URL);
            embeds.push(emb);
        }

        const msgId = gData[msgKey];
        try {
            if (msgId) {
                const msg = await channel.messages.fetch(msgId).catch(() => null);
                if (msg) {
                    await msg.edit({ content: "@here", embeds });
                    return;
                }
            }
        } catch (e) {}

        const newMsg = await channel.send({ content: "@here", embeds });
        gData[msgKey] = newMsg.id;
        saveRaidData(data);
    },

    async updateAllTops(client, gid, guild) {
        await module.exports.updateSingleBoard(client, gid, guild, 0, 10, "top10_channel_id", "top10_message_id");
        await module.exports.updateSingleBoard(client, gid, guild, 10, 20, "top20_channel_id", "top20_message_id");
        await module.exports.syncTopRoles(guild).catch(e => console.error("خطأ في syncTopRoles:", e));
    },

    async handleSetTop10Channel(interaction) {
        const gid = interaction.guildId;
        const channel = interaction.options.getChannel('channel');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        data[gid].top10_channel_id = channel.id;
        delete data[gid].top10_message_id;
        saveRaidData(data);

        await interaction.reply({ content: `✅ | تم تعيين قناة توب 10 إلى ${channel} !`, ephemeral: true });
        await module.exports.updateSingleBoard(interaction.client, gid, interaction.guild, 0, 10, "top10_channel_id", "top10_message_id");
    },

    async handleSetTop20Channel(interaction) {
        const gid = interaction.guildId;
        const channel = interaction.options.getChannel('channel');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        data[gid].top20_channel_id = channel.id;
        delete data[gid].top20_message_id;
        saveRaidData(data);

        await interaction.reply({ content: `✅ | تم تعيين قناة توب 20 إلى ${channel} !`, ephemeral: true });
        await module.exports.updateSingleBoard(interaction.client, gid, interaction.guild, 10, 20, "top20_channel_id", "top20_message_id");
    },

    async handleAvatarRobloxTop(interaction) {
        await interaction.showModal(new RobloxTopAvatarModal());
    },

    async handleSetCountry(interaction) {
        const gid = interaction.guildId;
        const member = interaction.options.getMember('member');
        const countryValue = interaction.options.getString('country_value');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        data[gid].member_countries[member.id] = countryValue.trim();
        saveRaidData(data);

        await interaction.reply({ content: `✅ | تم تحديث دولة ${member}`, ephemeral: true });
        await module.exports.updateAllTops(interaction.client, gid, interaction.guild);
    },

    // ✅ /end-raid: يعرض أزرار النتيجة (WIN / PEACE / LOSS) بدل فتح النافذة مباشرة
    async handleEndRaid(interaction) {
        const isBypass = BYPASS_IDS.has(interaction.user.id);
        if (!isBypass) {
            if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
                await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
                return;
            }
            const rem = getCooldownRemaining(interaction.guildId);
            if (rem > 0) {
                await interaction.reply({ content: `⏳ انتظر \`${Math.floor(rem / 3600)}س و ${Math.floor((rem % 3600) / 60)}د\``, ephemeral: true });
                return;
            }
        }

        const row = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId("raid_result_win").setLabel("WIN").setEmoji("🏆").setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId("raid_result_peace").setLabel("PEACE").setEmoji("🕊️").setStyle(ButtonStyle.Secondary),
            new ButtonBuilder().setCustomId("raid_result_loss").setLabel("LOSS").setEmoji("💀").setStyle(ButtonStyle.Danger)
        );

        await interaction.reply({
            content: "🏁 | اختر نتيجة الرايد:",
            components: [row],
            ephemeral: true
        });
    },

    async handleSetRoblox(interaction) {
        const gid = interaction.guildId;
        const username = interaction.options.getString('username');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        data[gid].roblox_users[interaction.user.id] = username.trim();
        saveRaidData(data);

        await interaction.reply({ content: `✅ | تم ربط يوزر روبلوكس الخاص بك (\`${username.trim()}\`)`, ephemeral: true });
        await module.exports.updateAllTops(interaction.client, gid, interaction.guild);
    },

    async handleSetRobloxUser(interaction) {
        const gid = interaction.guildId;
        const member = interaction.options.getMember('member');
        const username = interaction.options.getString('username');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        data[gid].roblox_users[member.id] = username.trim();
        saveRaidData(data);

        await interaction.reply({ content: `✅ | تم ربط يوزر روبلوكس \`${username.trim()}\` لـ ${member}`, ephemeral: true });
        await module.exports.updateAllTops(interaction.client, gid, interaction.guild);
    },

    async handleSync(interaction) {
        if (!BYPASS_IDS.has(interaction.user.id)) {
            await interaction.reply({ content: "❌ | للمالك فقط!", ephemeral: true });
            return;
        }
        await interaction.deferReply({ ephemeral: true });
        const synced = await interaction.client.application.commands.fetch();
        await interaction.followUp({ content: `✅ | تمت المزامنة بنجاح (\`${synced.size}\` أمر)`, ephemeral: true });
    },

    async handleRaidMentions(interaction) {
        const content = interaction.options.getString('mentions_content');
        const emb = new EmbedBuilder().setTitle("👤 | Mentions").setDescription(content).setColor(EMBED_COLOR);
        await interaction.reply({ embeds: [emb] });
    },

    async handleRaidList(interaction) {
        const gid = interaction.guildId;
        const data = loadRaidData();
        if (!data[gid] || !data[gid].raider_stats || Object.keys(data[gid].raider_stats).length === 0) {
            await interaction.reply({ content: "❌ | لا توجد مسجلات رايدات حتى الآن!", ephemeral: true });
            return;
        }

        const stats = data[gid].raider_stats;
        const blacklist = data[gid].blacklist || [];

        const filtered = Object.entries(stats).filter(([u, c]) => !blacklist.includes(u) && c > 0);
        const sortedTop = filtered.sort((a, b) => b[1] - a[1]).slice(0, 50);

        if (sortedTop.length === 0) {
            await interaction.reply({ content: "❌ | لا توجد أي بيانات لعرضها!", ephemeral: true });
            return;
        }

        const lines = sortedTop.map(([uid, cnt], idx) => {
            let medal = `#${idx + 1}`;
            if (idx === 0) medal = "🥇";
            else if (idx === 1) medal = "🥈";
            else if (idx === 2) medal = "🥉";
            return `${medal} <@${uid}> ──> **${cnt}** Raids Won`;
        });

        const embeds = [];
        let currentDesc = "";
        for (const line of lines) {
            if (currentDesc.length + line.length + 1 > 3900) {
                embeds.push(new EmbedBuilder().setTitle("🏆 | Top Raid Participants").setDescription(currentDesc).setColor(EMBED_COLOR));
                currentDesc = line + "\n";
            } else {
                currentDesc += line + "\n";
            }
        }
        if (currentDesc) {
            embeds.push(new EmbedBuilder().setTitle("🏆 | Top Raid Participants").setDescription(currentDesc).setColor(EMBED_COLOR));
        }

        await interaction.reply({ embeds: [embeds[0]], ephemeral: false });
        for (const extraEmb of embeds.slice(1)) {
            await interaction.channel.send({ embeds: [extraEmb] });
        }
    },

    async handleRaidAdd(interaction) {
        // ✅ مسموح: البايباس + CONTROL_IDS + الأدمن
        if (!RAID_ADD_IDS.has(interaction.user.id) && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const gid = interaction.guildId;
        const member = interaction.options.getMember('member');
        const amount = interaction.options.getInteger('amount');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        const current = data[gid].raider_stats[member.id] || 0;
        const newTotal = current + amount;
        data[gid].raider_stats[member.id] = newTotal;
        saveRaidData(data);

        const statsCog = interaction.client.memberStatsCog;
        if (statsCog && typeof statsCog.processMemberRaidUpdate === 'function') {
            await statsCog.processMemberRaidUpdate(interaction.guild, member, newTotal);
        }

        await interaction.reply({ content: `✅ | تمت إضافة \`${amount}\` رايد لـ ${member} وأصبح إجمالي رصيده: \`${newTotal}\``, ephemeral: true });
        await module.exports.updateAllTops(interaction.client, gid, interaction.guild);
    },

    async handleRaidSet(interaction) {
        if (!BYPASS_IDS.has(interaction.user.id) && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const gid = interaction.guildId;
        const member = interaction.options.getMember('member');
        const amount = interaction.options.getInteger('amount');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        data[gid].raider_stats[member.id] = amount;
        saveRaidData(data);

        const statsCog = interaction.client.memberStatsCog;
        if (statsCog && typeof statsCog.processMemberRaidUpdate === 'function') {
            await statsCog.processMemberRaidUpdate(interaction.guild, member, amount);
        }

        await interaction.reply({ content: `✅ | تم تعيين رصيد ${member} مباشرة إلى: \`${amount}\` رايد`, ephemeral: true });
        await module.exports.updateAllTops(interaction.client, gid, interaction.guild);
    },

    async handleSetAvatarRemove(interaction) {
        const gid = interaction.guildId;
        const topNumber = interaction.options.getInteger('top_number');
        const data = loadRaidData();
        if (data[gid] && data[gid].custom_avatars && data[gid].custom_avatars[topNumber.toString()]) {
            delete data[gid].custom_avatars[topNumber.toString()];
            saveRaidData(data);
            await module.exports.updateAllTops(interaction.client, gid, interaction.guild);
            await interaction.reply({ content: `✅ | تم إزالة الصورة المخصصة للتوب رقم \`${topNumber}\` بنجاح.`, ephemeral: true });
            return;
        }
        await interaction.reply({ content: `❌ | لا توجد صورة مخصصة مسجلة للتوب رقم \`${topNumber}\`.`, ephemeral: true });
    },

    async handleRaidReset(interaction) {
        if (!BYPASS_IDS.has(interaction.user.id) && !interaction.member.permissions.has(PermissionFlagsBits.Administrator)) {
            await interaction.reply({ content: "❌ | ليس لديك صلاحية!", ephemeral: true });
            return;
        }
        const gid = interaction.guildId;
        const member = interaction.options.getMember('member');
        const data = loadRaidData();
        if (!data[gid]) data[gid] = newGuildData();

        if (member) {
            data[gid].raider_stats[member.id] = 0;
            saveRaidData(data);
            await interaction.reply({ content: `✅ | تم تصفير رايدات ${member}`, ephemeral: true });
        } else {
            data[gid].raider_stats = {};
            data[gid].win_streak = 0;
            saveRaidData(data);
            await interaction.reply({ content: "✅ | تم تصفير نقاط الجميع", ephemeral: true });
        }
        await module.exports.updateAllTops(interaction.client, gid, interaction.guild);
    }
};
