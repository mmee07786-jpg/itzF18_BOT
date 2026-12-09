// cogs/caption.js
// أمر /caption : يضيف شريط أبيض مع نص فوق الصورة أو الـ GIF (مثل esmBot)
// المكتبات المطلوبة:  npm i @napi-rs/canvas gif-encoder-2 gifuct-js

const fs = require('fs');
const path = require('path');
const { SlashCommandBuilder, AttachmentBuilder } = require('discord.js');
const { createCanvas, loadImage, GlobalFonts } = require('@napi-rs/canvas');
const GIFEncoder = require('gif-encoder-2');
const { parseGIF, decompressFrames } = require('gifuct-js');

const MAX_BYTES = 25 * 1024 * 1024; // أقصى حجم للصورة
const MAX_WIDTH = 600;              // أقصى عرض للناتج
const MAX_FRAMES = 300;             // أقصى عدد فريمات للـ GIF

// خط اختياري: حط ملف الخط في fonts/caption.ttf (مثلاً Impact أو Futura)
const FONT_PATH = path.join(__dirname, '..', 'fonts', 'caption.ttf');
let FONT_FAMILY = 'Impact, "Arial Black", Arial, sans-serif';
try {
    if (fs.existsSync(FONT_PATH)) {
        GlobalFonts.registerFromPath(FONT_PATH, 'CaptionFont');
        FONT_FAMILY = 'CaptionFont, ' + FONT_FAMILY;
    }
} catch (_) {}

// ===================== تعريف الأمر =====================
const captionCommand = new SlashCommandBuilder()
    .setName('caption')
    .setDescription('يضيف نص (كابشن) فوق صورة أو GIF')
    .addStringOption(o => o.setName('text').setDescription('النص اللي تبي تحطه').setRequired(true).setMaxLength(500))
    .addAttachmentOption(o => o.setName('image').setDescription('الصورة أو الـ GIF'))
    .addStringOption(o => o.setName('link').setDescription('رابط مباشر لصورة أو GIF'))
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
    if (len > MAX_BYTES) throw new Error('TOO_BIG');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('TOO_BIG');
    return buf;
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

function computeLayout(text, srcW, srcH) {
    const scale = Math.min(1, MAX_WIDTH / srcW);
    const w = Math.max(2, Math.round(srcW * scale));
    const h = Math.max(2, Math.round(srcH * scale));
    const m = createCanvas(w, 10).getContext('2d');
    const pad = Math.round(w * 0.04);

    let size = Math.max(18, Math.round(w / 8));
    let lines, lineH;
    for (;;) {
        m.font = `bold ${size}px ${FONT_FAMILY}`;
        lines = wrapText(m, text, w - pad * 2);
        lineH = Math.round(size * 1.15);
        if ((lines.length * lineH <= h * 0.6 && lines.length <= 8) || size <= 14) break;
        size = Math.round(size * 0.85);
    }
    const barH = lines.length * lineH + pad * 2;
    return { w, h, barH, size, lines, lineH, pad, totalH: barH + h };
}

function renderFrame(ctx, src, L) {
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
async function captionStatic(buf, text, togif) {
    const img = await loadImage(buf);
    const L = computeLayout(text, img.width, img.height);
    const canvas = createCanvas(L.w, L.totalH);
    const ctx = canvas.getContext('2d');
    renderFrame(ctx, img, L);

    if (!togif) return { data: canvas.toBuffer('image/png'), ext: 'png' };

    const enc = new GIFEncoder(L.w, L.totalH, 'neuquant', false);
    enc.start();
    enc.setRepeat(0);
    enc.setQuality(10);
    enc.setDelay(100);
    enc.addFrame(ctx);
    enc.finish();
    return { data: enc.out.getData(), ext: 'gif' };
}

async function captionGif(buf, text) {
    const gif = parseGIF(buf);
    const frames = decompressFrames(gif, true);
    if (!frames.length) throw new Error('BAD_IMAGE');
    if (frames.length > MAX_FRAMES) throw new Error('TOO_MANY_FRAMES');

    const sw = gif.lsd.width;
    const sh = gif.lsd.height;
    const L = computeLayout(text, sw, sh);

    const full = createCanvas(sw, sh);
    const fctx = full.getContext('2d');
    const out = createCanvas(L.w, L.totalH);
    const octx = out.getContext('2d');

    const enc = new GIFEncoder(L.w, L.totalH, 'neuquant', false);
    enc.start();
    enc.setRepeat(0);
    enc.setQuality(10);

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
    return { data: enc.out.getData(), ext: 'gif' };
}

// ===================== المعالج الرئيسي =====================
async function handleCaption(interaction) {
    const text = interaction.options.getString('text', true).trim();
    const attachment = interaction.options.getAttachment('image');
    const link = interaction.options.getString('link');
    const togif = interaction.options.getBoolean('togif') || false;
    const spoiler = interaction.options.getBoolean('spoiler') || false;
    const ephemeral = interaction.options.getBoolean('ephemeral') || false;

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

        const result = isGif ? await captionGif(buf, text) : await captionStatic(buf, text, togif);

        const name = `${spoiler ? 'SPOILER_' : ''}caption.${result.ext}`;
        const file = new AttachmentBuilder(result.data, { name });
        await interaction.editReply({ files: [file] });
    } catch (e) {
        console.error('خطأ في أمر /caption:', e);
        let msg = '❌ | صار خطأ أثناء معالجة الصورة.';
        if (e.message === 'TOO_BIG') msg = '❌ | حجم الصورة كبير (الحد 25MB).';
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
