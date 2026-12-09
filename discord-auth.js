// discord-auth.js
// نظام تسجيل الدخول بحساب ديسكورد (OAuth2) - يحتاج Node 18+
// المتغيرات المطلوبة (.env أو إعدادات الاستضافة):
//   DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_REDIRECT_URI

const express = require('express');
const crypto = require('crypto');

const router = express.Router();

const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET;
const REDIRECT_URI = process.env.DISCORD_REDIRECT_URI; // مثال: https://yoursite.com/auth/discord/callback

// الصلاحيات المطلوبة: identify = الاسم والصورة والـ ID | email = الإيميل (احذفه إذا ما تحتاجه)
const SCOPES = 'identify email';

function avatarUrl(u) {
    if (u.avatar) {
        const ext = u.avatar.startsWith('a_') ? 'gif' : 'png';
        return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.${ext}?size=128`;
    }
    const idx = Number((BigInt(u.id) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
}

// 1) يحوّل المستخدم لصفحة ديسكورد
router.get('/auth/discord', (req, res) => {
    const state = crypto.randomBytes(16).toString('hex');
    req.session.oauthState = state;

    const params = new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'code',
        scope: SCOPES,
        state,
        prompt: 'none' // لو سبق وافق ما يسأله مرة ثانية
    });
    req.session.save(() => res.redirect(`https://discord.com/oauth2/authorize?${params}`));
});

// 2) ديسكورد يرجّع المستخدم هنا
router.get('/auth/discord/callback', async (req, res) => {
    const { code, state, error } = req.query;

    if (error) return res.redirect('/login.html?error=denied');

    if (!code || !state || state !== req.session.oauthState) {
        return res.status(400).send('طلب غير صالح. ارجع وجرّب تسجل دخول من جديد.');
    }
    delete req.session.oauthState;

    try {
        const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
                client_id: CLIENT_ID,
                client_secret: CLIENT_SECRET,
                grant_type: 'authorization_code',
                code: String(code),
                redirect_uri: REDIRECT_URI
            })
        });
        if (!tokenRes.ok) throw new Error(`token ${tokenRes.status}`);
        const token = await tokenRes.json();

        const userRes = await fetch('https://discord.com/api/users/@me', {
            headers: { Authorization: `Bearer ${token.access_token}` }
        });
        if (!userRes.ok) throw new Error(`user ${userRes.status}`);
        const u = await userRes.json();

        // نخزن فقط اللي نحتاجه (بدون التوكن)
        req.session.user = {
            id: u.id,
            username: u.username,
            name: u.global_name || u.username,
            avatar: avatarUrl(u),
            email: u.email || null
        };
        req.session.save(() => res.redirect('/login.html'));
    } catch (e) {
        console.error('خطأ في تسجيل الدخول بديسكورد:', e);
        res.redirect('/login.html?error=failed');
    }
});

// 3) معلومات المستخدم الحالي (للواجهة)
router.get('/auth/me', (req, res) => {
    res.json({ user: req.session.user || null });
});

// 4) تسجيل الخروج
router.post('/auth/logout', (req, res) => {
    req.session.destroy(() => {
        res.clearCookie('connect.sid');
        res.json({ ok: true });
    });
});

// ميدلوير لحماية الصفحات: app.get('/dashboard', requireLogin, ...)
function requireLogin(req, res, next) {
    if (req.session && req.session.user) return next();
    res.redirect('/login.html');
}

module.exports = { router, requireLogin };
