// server.js - مثال تشغيل الموقع مع نظام تسجيل الدخول
// npm i express express-session

const path = require('path');
const express = require('express');
const session = require('express-session');
const { router: discordAuth, requireLogin } = require('./discord-auth.js');

const app = express();

// لو موقعك ورا proxy (Render, Railway, Heroku, Nginx...) لازم هذا السطر
app.set('trust proxy', 1);

app.use(session({
    secret: process.env.SESSION_SECRET || 'غيّر-هذا-الى-نص-عشوائي-طويل',
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production', // يتطلب HTTPS
        maxAge: 7 * 24 * 60 * 60 * 1000
    }
}));

app.use(discordAuth);
app.use(express.static(path.join(__dirname, 'public'))); // حط login.html داخل مجلد public

// مثال صفحة محمية
app.get('/dashboard', requireLogin, (req, res) => {
    res.send(`أهلاً ${req.session.user.name}`);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`الموقع شغال على المنفذ ${PORT}`));
