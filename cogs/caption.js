// cogs/caption.js
// أمر /caption : يضيف شريط أبيض مع نص فوق الصورة أو الـ GIF (مثل esmBot)
// المكتبات المطلوبة:  npm i @napi-rs/canvas gif-encoder-2 gifuct-js
// الخط: لازم ملف fonts/caption.ttf يكون بالمجلد الرئيسي للمشروع (جنب index.js)

const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, AttachmentBuilder } = require('discord.js');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const GIFEncoder = require('gif-encoder-2');
const { parseGIF, decompressFrames } = require('gifuct-js');

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024; // أقصى حجم للصورة الأصلية
const STATIC_MAX_W = 3840;                   // أقصى عرض للصور الثابتة (4K)
const GIF_MAX_W = 1920;                      // أقصى عرض للـ GIF (1080p) - بسبب حدود الحجم والرام
const MAX_PIXELS = 12_000_000;               // أقصى عدد بكسلات للناتج (حماية الرام)
const MAX_FRAMES = 300;                      // أقصى عدد فريمات للـ GIF

// ===================== الخط =====================
// الاستضافات غالباً ما فيها خطوط، فبدون ملف خط النص ما يظهر. نحمّل الخط من المشروع نفسه.
const FONT_PATHS = [
    path.join(__dirname, '..', 'fonts', 'caption.ttf'),
    path.join(__dirname, 'fonts', 'caption.ttf'),
    path.join(process.cwd(), 'fonts', 'caption.ttf')
];
let FONT_LOADED = false;
for (const p of FONT_PATHS) {
    try {
        if (fs.existsSync(p)) {
            const key = GlobalFonts.registerFromPath(p, 'CaptionFont');
            if (key) {
                FONT_LOADED = true;
                console.log(`[caption] ✅ تم تحميل الخط من ${p}`);
                break;
            }
        }
    } catch (e) {
        console.error(`[caption] فشل تحميل الخط من ${p}: ${e.message}`);
    }
}
if (!FONT_LOADED) {
    console.warn('[caption] ⚠️ ملف الخط fonts/caption.ttf غير موجود - النص ممكن ما يظهر! ارفع الملف بالمجلد الرئيسي.');
}
const FONT_FAMILY = 'CaptionFont, "DejaVu Sans", Arial, sans-serif';

// ===================== تعريف الأمر =====================
const captionCommand = new SlashCommandBuilder()
    .setName('caption')
    .setDescription('يضيف نص (كابشن) فوق صورة أو GIF')
    .addStringOption(o => o.setName('text').setDescription('النص اللي تبي تحطه').setRequired(true).setMaxLength(500))
    .addAttachmentOption(o => o.setName('image').setDescription('الصورة أو الـ GIF'))
    .addStringOption(o => o.setName('link').setDescription('رابط مباشر لصورة أو GIF'))
    .addStringOption(o => o.setName('resolution').setDescription('دقة الناتج (الافتراضي: الأصلية)')
        .addChoices(
            { name: 'الأصلية', value: 'original' },
            { name: 'HD 720p', value: '1280' },
            { name: 'Full HD 1080p', value: '1920' },
            { name: '2K', value: '2560' },
            { name: '4K (للصور الثابتة فقط - الـ GIF أقصاه 1080p)', value: '3840' }
        ))
    .addBooleanOption(o => o.setName('togif').setDescription('حوّل الناتج إلى GIF'))
    .addBooleanOption(o => o.setName('spoiler').setDescription('أرسل الناتج كسبويلر'))
    .addBooleanOption(o => o.setName('ephemeral').setDescription('الرد يظهر لك فقط'));

// ===================== أدوات مساعدة =====================
function isHttpUrl(s) {
    try {
        const u = new URL(s);
        return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (_) {
        return false;
    }
}

async function download(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('DOWNLOAD_FAILED');
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_DOWNLOAD_BYTES) throw new Error('TOO_BIG');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_DOWNLOAD_BYTES) throw new Error('TOO_BIG');
    return buf;
}

// حد الرفع حسب مستوى بوست السيرفر
function uploadLimit(guild) {
    const tier = guild ? guild.premiumTier : 0;
    const mb = tier >= 3 ? 100 : tier >= 2 ? 50 : 10;
    return Math.floor(mb * 1024 * 1024 * 0.95);
}

// يدور على آخر صورة بالروم لو المستخدم ما حط صورة
async function findRecentImage(channel) {
    try {
        const msgs = await channel.messages.fetch({ limit: 30 });
        for (const m of msgs.values()) {
            for (const a of m.attachments.values()) {
                if (a.contentType && a.contentType.startsWith('image/')) return a.url;
            }
            for (const e of m.embeds) {
                if (e.image && e.image.url) return e.image.url;
                if (e.thumbnail && e.thumbnail.url) return e.thumbnail.url;
            }
            const match = m.content && m.content.match(/https?:\/\/\S+\.(?:png|jpe?g|gif|webp)(?:\?\S*)?/i);
            if (match) return match[0];
        }
    } catch (_) {}
    return null;
}

function wrapText(ctx, text, maxWidth) {
    const lines = [];
    for (const para of text.split('\n')) {
        let line = '';
        for (const word of para.split(/\s+/).filter(Boolean)) {
            let w = word;
            // كلمة أطول من العرض: نقطعها
            while (ctx.measureText(w).width > maxWidth && w.length > 1) {
                let cut = w.length - 1;
                while (cut > 1 && ctx.measureText(w.slice(0, cut)).width > maxWidth) cut--;
                if (line) { lines.push(line); line = ''; }
                lines.push(w.slice(0, cut));
                w = w.slice(cut);
            }
            const test = line ? line + ' ' + w : w;
            if (ctx.measureText(test).width <= maxWidth) {
                line = test;
            } else {
                if (line) lines.push(line);
                line = w;
            }
        }
        lines.push(line);
    }
    return lines.length ? lines : [''];
}

// targetW = العرض المطلوب (null = الأصلي) ، maxW = أقصى عرض مسموح
function computeLayout(text, srcW, srcH, targetW, maxW) {
    let w = Math.min(targetW || srcW, maxW);
    w = Math.max(2, Math.round(w));
    let h = Math.max(2, Math.round(srcH * w / srcW));

    // حماية الرام: نصغّر لو عدد البكسلات كبير (نحسب مع الشريط تقريباً)
    while (w * h * 1.25 > MAX_PIXELS && w > 64) {
        w = Math.round(w * 0.92);
        h = Math.max(2, Math.round(srcH * w / srcW));
    }

    const m = createCanvas(w, 10).getContext('2d');
    const pad = Math.round(w * 0.04);

    let size = Math.max(18, Math.round(w / 8));
    let lines, lineH;
    for (;;) {
        m.font = `bold ${size}px ${FONT_FAMILY}`;
        lines = wrapText(m, text, w - pad * 2);
        lineH = Math.round(size * 1.2);
        if ((lines.length * lineH <= h * 0.6 && lines.length <= 8) || size <= 14) break;
        size = Math.round(size * 0.85);
    }
    const barH = lines.length * lineH + pad * 2;
    return { w, h, barH, size, lines, lineH, pad, totalH: barH + h };
}

function renderFrame(ctx, src, L) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, L.w, L.totalH);
    ctx.drawImage(src, 0, L.barH, L.w, L.h);
    ctx.fillStyle = '#000000';
    ctx.font = `bold ${L.size}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    L.lines.forEach((ln, i) => ctx.fillText(ln, L.w / 2, L.pad + i * L.lineH));
}

// ===================== المعالجة =====================
async function captionStatic(buf, text, togif, targetW, limit) {
    const img = await loadImage(buf);
    const maxW = togif ? GIF_MAX_W : STATIC_MAX_W;
    const L = computeLayout(text, img.width, img.height, targetW, maxW);
    const canvas = createCanvas(L.w, L.totalH);
    const ctx = canvas.getContext('2d');
    renderFrame(ctx, img, L);

    if (togif) {
        const enc = new GIFEncoder(L.w, L.totalH, 'neuquant', false);
        enc.start();
        enc.setRepeat(0);
        enc.setQuality(L.w > 1000 ? 20 : 10);
        enc.setDelay(100);
        enc.addFrame(ctx);
        enc.finish();
        return { data: enc.out.getData(), ext: 'gif', width: L.w };
    }

    // PNG أولاً (أفضل جودة)، وإذا كبير نجرب JPEG
    let data = canvas.toBuffer('image/png');
    let ext = 'png';
    if (data.length > limit) {
        data = canvas.toBuffer('image/jpeg', 92);
        ext = 'jpg';
        if (data.length > limit) data = canvas.toBuffer('image/jpeg', 80);
    }
    return { data, ext, width: L.w };
}

async function captionGif(buf, text, targetW) {
    const gif = parseGIF(buf);
    const frames = decompressFrames(gif, true);
    if (!frames.length) throw new Error('BAD_IMAGE');
    if (frames.length > MAX_FRAMES) throw new Error('TOO_MANY_FRAMES');

    const sw = gif.lsd.width;
    const sh = gif.lsd.height;
    const L = computeLayout(text, sw, sh, targetW, GIF_MAX_W);

    const full = createCanvas(sw, sh);
    const fctx = full.getContext('2d');
    const out = createCanvas(L.w, L.totalH);
    const octx = out.getContext('2d');

    const enc = new GIFEncoder(L.w, L.totalH, 'neuquant', false);
    enc.start();
    enc.setRepeat(0);
    enc.setQuality(L.w > 1000 ? 20 : 10);

    let prev = null;
    let snapshot = null;
    for (const f of frames) {
        // تنفيذ طريقة التخلص (disposal) من الفريم السابق
        if (prev) {
            if (prev.disposalType === 2) {
                fctx.clearRect(prev.dims.left, prev.dims.top, prev.dims.width, prev.dims.height);
            } else if (prev.disposalType === 3 && snapshot) {
                fctx.putImageData(snapshot, 0, 0);
            }
        }
        snapshot = f.disposalType === 3 ? fctx.getImageData(0, 0, sw, sh) : null;

        const { width, height, left, top } = f.dims;
        const pc = createCanvas(width, height);
        const pctx = pc.getContext('2d');
        const id = pctx.createImageData(width, height);
        id.data.set(f.patch);
        pctx.putImageData(id, 0, 0);
        fctx.drawImage(pc, left, top);

        renderFrame(octx, full, L);
        enc.setDelay(Math.max(20, f.delay || 100));
        enc.addFrame(octx);
        prev = f;
    }
    enc.finish();
    return { data: enc.out.getData(), ext: 'gif', width: L.w };
}

// ينتج الصورة، وإذا الناتج أكبر من حد الرفع يصغّر العرض تلقائياً ويعيد المحاولة
async function produce(buf, text, reqW, isGif, togif, limit) {
    let target = reqW;
    for (let attempt = 0; attempt < 4; attempt++) {
        const out = isGif
            ? await captionGif(buf, text, target)
            : await captionStatic(buf, text, togif, target, limit);
        if (out.data.length <= limit) return out;
        target = Math.round(out.width * 0.75);
    }
    throw new Error('TOO_BIG_OUTPUT');
}

// ===================== المعالج الرئيسي =====================
async function handleCaption(interaction) {
    const text = interaction.options.getString('text', true).trim();
    const attachment = interaction.options.getAttachment('image');
    const link = interaction.options.getString('link');
    const resolution = interaction.options.getString('resolution') || 'original';
    const togif = interaction.options.getBoolean('togif') || false;
    const spoiler = interaction.options.getBoolean('spoiler') || false;
    const ephemeral = interaction.options.getBoolean('ephemeral') || false;
    const reqW = resolution === 'original' ? null : parseInt(resolution, 10);

    await interaction.deferReply({ ephemeral });

    let url = null;
    if (attachment) {
        if (!attachment.contentType || !attachment.contentType.startsWith('image/')) {
            return interaction.editReply('❌ | الملف اللي رفعته مو صورة.');
        }
        url = attachment.url;
    } else if (link) {
        if (!isHttpUrl(link)) return interaction.editReply('❌ | الرابط غير صالح.');
        url = link;
    } else if (interaction.channel) {
        url = await findRecentImage(interaction.channel);
    }

    if (!url) {
        return interaction.editReply('❌ | ما لقيت صورة. ارفع صورة أو حط رابط مباشر.');
    }

    try {
        const buf = await download(url);
        const isGif = buf.slice(0, 3).toString('ascii') === 'GIF';
        const limit = uploadLimit(interaction.guild);

        const result = await produce(buf, text, reqW, isGif, togif, limit);

        const name = `${spoiler ? 'SPOILER_' : ''}caption.${result.ext}`;
        const file = new AttachmentBuilder(result.data, { name });

        let note = '';
        if (reqW && result.width < Math.min(reqW, (isGif || togif) ? GIF_MAX_W : STATIC_MAX_W)) {
            note = `ℹ️ تم تصغير الدقة إلى ${result.width}px عشان تناسب حد رفع ديسكورد.`;
        } else if (reqW && reqW > GIF_MAX_W && (isGif || togif)) {
            note = `ℹ️ الـ GIF أقصى دقة له ${GIF_MAX_W}px (1080p).`;
        }
        await interaction.editReply({ content: note || undefined, files: [file] });
    } catch (e) {
        console.error('خطأ في أمر /caption:', e);
        let msg = '❌ | صار خطأ أثناء معالجة الصورة.';
        if (e.message === 'TOO_BIG') msg = '❌ | حجم الصورة كبير (الحد 25MB).';
        else if (e.message === 'TOO_BIG_OUTPUT') msg = '❌ | الناتج كبير حتى بعد التصغير، جرّب دقة أقل.';
        else if (e.message === 'TOO_MANY_FRAMES') msg = `❌ | الـ GIF طويل جداً (الحد ${MAX_FRAMES} فريم).`;
        else if (e.message === 'DOWNLOAD_FAILED') msg = '❌ | ما قدرت أحمّل الصورة من الرابط.';
        else if (e.message === 'BAD_IMAGE') msg = '❌ | الملف مو صورة صالحة.';
        await interaction.editReply(msg).catch(() => {});
    }
}

module.exports = {
    captionCommand,
    handleCaption
};
