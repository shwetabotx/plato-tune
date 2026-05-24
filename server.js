import express from 'express';
import axios from 'axios';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { createServer } from 'http';
import { Server } from 'socket.io';

import connectDB from './config/db.js';
import User from './models/User.js';
import Message from './models/Message.js';

dotenv.config();

// --- CONFIGURATION ---
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI;
const SCOPES = 'user-read-private user-read-email user-top-read';
const PORT = process.env.PORT || 8888;

// --- INITIALIZE ---
connectDB();

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);

app.use(cors()).use(cookieParser()).use(express.urlencoded({ extended: true })).use(express.json());
app.use(express.static('public'));

// --- UTILS ---
const generateRandomString = (l) => { let t=''; const p='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'; for(let i=0;i<l;i++) t+=p.charAt(Math.floor(Math.random()*p.length)); return t; };
const getReciprocalRankValue = (r) => 1/r;
const getDotProduct = (a,b) => { let p=0; for(let k in a) if(b[k]) p+=a[k]*b[k]; return p; };
const getMagnitude = (v) => { let s=0; for(let k in v) s+=v[k]*v[k]; return Math.sqrt(s); };
const getRoomId = (id1, id2) => [id1, id2].sort().join('_');

// --- SCORING ALGORITHMS ---
function calculateArtistScore(a, b) {
    if (!a?.length || !b?.length) return 0;
    let sum = 0; const mapB = new Map(b.map((x, i) => [x.id, i + 1]));
    a.forEach((x, i) => { const rB = mapB.get(x.id); if(rB) sum += (getReciprocalRankValue(i+1) + getReciprocalRankValue(rB))/2; });
    return Math.min(Math.round((sum / 4.5) * 100), 100);
}
function calculateTrackScore(a, b) {
    if (!a?.length || !b?.length) return { score: 0, shared: [] };
    let sum = 0; let shared = [];
    const mapB = new Map(b.map((x, i) => [x.id, { rank: i + 1, data: x }]));
    a.forEach((x, i) => { 
        const match = mapB.get(x.id); 
        if(match) {
            sum += (getReciprocalRankValue(i+1) + getReciprocalRankValue(match.rank))/2;
            shared.push(x);
        }
    });
    return { score: Math.min(Math.round((sum / 4.5) * 100), 100), shared };
}
function calculateGenreScore(a, b) {
    if (!a?.length || !b?.length) return 0;
    const build = (l) => { const v={}; l.forEach((x,i)=>{ const w=1/(i+1); x.genres.forEach(g=>v[g]=(v[g]||0)+w); }); return v; };
    const vA = build(a), vB = build(b);
    const dot = getDotProduct(vA, vB), mA = getMagnitude(vA), mB = getMagnitude(vB);
    if(mA===0 || mB===0) return 0;
    return Math.min(Math.round((dot / (mA * mB)) * 100), 100);
}
function calculateAudioScore(a, b) {
    if(!a?.length || !b?.length) return 0;
    const avg = (l) => { const s={d:0,e:0,v:0,a:0,i:0}; l.forEach(f=>{s.d+=f.danceability;s.e+=f.energy;s.v+=f.valence;s.a+=f.acousticness;s.i+=f.instrumentalness}); const c=l.length; return {d:s.d/c,e:s.e/c,v:s.v/c,a:s.a/c,i:s.i/c}; };
    const A = avg(a), B = avg(b);
    const dist = Math.sqrt(Math.pow(A.d-B.d,2)+Math.pow(A.e-B.e,2)+Math.pow(A.v-B.v,2)+Math.pow(A.a-B.a,2)+Math.pow(A.i-B.i,2));
    return Math.min(Math.max(Math.round((1-(dist/2.236))*100), 0), 100);
}

function calculateCompatibility(pA, pB) {
    const sArtist = calculateArtistScore(pA.musicProfile.artists, pB.musicProfile.artists);
    const sGenre = calculateGenreScore(pA.musicProfile.artists, pB.musicProfile.artists);
    const tResult = calculateTrackScore(pA.musicProfile.tracks, pB.musicProfile.tracks);
    const sAudio = calculateAudioScore(pA.musicProfile.audioFeatures, pB.musicProfile.audioFeatures);
    
    const total = (0.35*sArtist) + (0.30*sGenre) + (0.20*tResult.score) + (0.15*sAudio);
    return { 
        score: Math.floor(total), 
        S_Artist: sArtist, S_Genre: sGenre, S_Track: tResult.score, S_Audio: sAudio, 
        sharedTracks: tResult.shared,
        isMatch: total >= 0 
    };
}

// --- DATA FETCHING ---
async function fetchUserMusicData(accessToken) {
    const headers = { 'Authorization': 'Bearer ' + accessToken };
    let itemsA = [], itemsT = [], feats = [];
    let dataSource = 'EMPTY';

    try {
        const [artistsRes, tracksRes] = await Promise.all([
            axios.get('https://api.spotify.com/v1/me/top/artists?limit=50&time_range=short_term', { headers }),
            axios.get('https://api.spotify.com/v1/me/top/tracks?limit=50&time_range=short_term', { headers })
        ]);
        itemsA = artistsRes.data.items;
        itemsT = tracksRes.data.items;
        if (itemsA.length > 0) dataSource = 'REAL';
    } catch (error) {
        console.error("❌ Failed to fetch Artists/Tracks:", error.message);
        return { source: 'ERROR', artists: [], tracks: [], audioFeatures: [] };
    }

    try {
        const ids = itemsT.map(t => t.id).join(',');
        if(ids) {
            const creds = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
            const tokenRes = await axios.post('https://accounts.spotify.com/api/token', 'grant_type=client_credentials', {
                headers: { 'Authorization': `Basic ${creds}`, 'Content-Type': 'application/x-www-form-urlencoded' }
            });
            const fRes = await axios.get(`https://api.spotify.com/v1/audio-features?ids=${ids}`, {
                headers: { 'Authorization': `Bearer ${tokenRes.data.access_token}` }
            });
            feats = fRes.data.audio_features.filter(f=>f);
        }
    } catch (error) {
        console.error("⚠️ Audio Features Failed. Proceeding without vibe score.");
        feats = [];
    }

    return { source: dataSource, artists: itemsA, tracks: itemsT, audioFeatures: feats };
}

// --- ROUTES ---
app.get('/login', (req, res) => {
    const state = generateRandomString(16);
    res.cookie('spotify_auth_state', state);
    res.redirect('https://accounts.spotify.com/authorize/?' + new URLSearchParams({
        response_type: 'code', client_id: CLIENT_ID, scope: SCOPES, redirect_uri: REDIRECT_URI, state
    }).toString());
});

app.get('/callback', async (req, res) => {
    const code = req.query.code || null;
    try {
        const tokenRes = await axios.post('https://accounts.spotify.com/api/token', 
            new URLSearchParams({ code, redirect_uri: REDIRECT_URI, grant_type: 'authorization_code' }).toString(),
            { headers: { 'Authorization': 'Basic ' + (Buffer.from(CLIENT_ID + ':' + CLIENT_SECRET).toString('base64')), 'Content-Type': 'application/x-www-form-urlencoded' } }
        );
        const { access_token, refresh_token } = tokenRes.data;
        const profileRes = await axios.get('https://api.spotify.com/v1/me', { headers: { 'Authorization': 'Bearer ' + access_token } });
        const musicData = await fetchUserMusicData(access_token);
        
        const user = await User.findOneAndUpdate(
            { spotifyId: profileRes.data.id },
            {
                spotifyId: profileRes.data.id,
                displayName: profileRes.data.display_name,
                profileData: profileRes.data,
                musicProfile: musicData,
                tokens: { access_token, refresh_token },
                lastLogin: new Date()
            },
            { upsert: true, new: true }
        );
        res.redirect(`/dashboard.html?user_id=${user.spotifyId}`);
    } catch (error) { res.redirect('/?error=login_failed'); }
});

app.post('/api/user/update', async (req, res) => {
    const { userId, bio, instagramHandle } = req.body;
    if (!userId) return res.status(400).json({ error: 'User ID required' });
    try {
        const updatedUser = await User.findOneAndUpdate(
            { spotifyId: userId }, { bio, instagramHandle }, { new: true }
        );
        res.json({ success: true, user: updatedUser });
    } catch (error) { res.status(500).json({ error: 'Failed to update profile' }); }
});

// ADD CUSTOM QUESTION
app.post('/api/user/question', async (req, res) => {
    const { userId, question, optionA, optionB } = req.body;
    if (!userId || !question || !optionA || !optionB) return res.status(400).json({ error: 'Missing fields' });
    
    try {
        const newQ = { text: question, a: optionA, b: optionB };
        // Use { new: true } to return the updated user document
        const user = await User.findOneAndUpdate(
            { spotifyId: userId }, 
            { $push: { customQuestions: newQ } },
            { new: true }
        );
        // Return the specific question that was just added (it will now have an _id)
        const savedQuestion = user.customQuestions[user.customQuestions.length - 1];
        res.json({ success: true, question: savedQuestion });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to add question' });
    }
});

// DELETE CUSTOM QUESTION
app.post('/api/user/question/delete', async (req, res) => {
    const { userId, questionId } = req.body;
    if (!userId || !questionId) return res.status(400).json({ error: 'Missing IDs' });

    try {
        const user = await User.findOneAndUpdate(
            { spotifyId: userId },
            { $pull: { customQuestions: { _id: questionId } } },
            { new: true }
        );
        res.json({ success: true, customQuestions: user.customQuestions });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to delete question' });
    }
});

app.post('/api/user/block', async (req, res) => {
    const { userId, blockId } = req.body;
    if (!userId || !blockId) return res.status(400).json({ error: 'Missing IDs' });
    try {
        const user = await User.findOne({ spotifyId: userId });
        if (!user) return res.status(404).json({ error: 'User not found' });
        const isBlocked = user.blockedUsers && user.blockedUsers.includes(blockId);
        if (isBlocked) {
            await User.findOneAndUpdate({ spotifyId: userId }, { $pull: { blockedUsers: blockId } }, { new: true });
        } else {
            await User.findOneAndUpdate({ spotifyId: userId }, { $addToSet: { blockedUsers: blockId } }, { new: true });
        }
        res.json({ success: true, isBlocked: !isBlocked });
    } catch (error) { res.status(500).json({ error: 'Failed to block user' }); }
});

app.get('/api/match', async (req, res) => {
    const userId = req.query.user_id;
    const user = await User.findOne({ spotifyId: userId });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const potentialMatches = await User.find({ 
        spotifyId: { $ne: userId, $nin: user.blockedUsers || [] },
        blockedUsers: { $ne: userId } 
    });

    let matchResults = [];

    for (const candidate of potentialMatches) {
        const result = calculateCompatibility(user, candidate);
        if (result.score >= 0) {
            matchResults.push({
                profile: candidate.profileData,
                musicProfile: candidate.musicProfile,
                dbData: { bio: candidate.bio, instagramHandle: candidate.instagramHandle },
                customQuestions: candidate.customQuestions || [],
                matchResult: result,
                spotifyId: candidate.spotifyId
            });
        }
    }
    matchResults.sort((a, b) => b.matchResult.score - a.matchResult.score);

    let blockedInfo = [];
    if (user.blockedUsers && user.blockedUsers.length > 0) {
        const blockedDocs = await User.find({ spotifyId: { $in: user.blockedUsers } });
        blockedInfo = blockedDocs.map(u => ({ id: u.spotifyId, name: u.displayName }));
    }

    res.json({ 
        userProfile: { 
            spotifyId: user.spotifyId, 
            profile: user.profileData, 
            musicProfile: user.musicProfile,
            bio: user.bio,
            instagramHandle: user.instagramHandle,
            customQuestions: user.customQuestions || []
        }, 
        matches: matchResults.slice(0, 10),
        blockedList: blockedInfo
    });
});

// --- SOCKET.IO CHAT & GAMES ---
io.on('connection', (socket) => {
    
    socket.on('join_chat', async ({ myId, matchId }) => {
        if(!myId || !matchId) return;
        const room = getRoomId(myId, matchId);
        socket.join(room);
        try {
            const history = await Message.find({ room: room }).sort({ timestamp: 1 }).limit(50);
            history.forEach(msg => socket.emit('receive_msg', { id: msg._id, senderId: msg.senderId, user: msg.user, text: msg.isDeleted ? "This message was deleted." : msg.text, isDeleted: msg.isDeleted }));
        } catch(e) {}
    });

    socket.on('send_msg', async (data) => {
        if(!data.myId || !data.matchId) return;
        const room = getRoomId(data.myId, data.matchId);
        try {
            const newMessage = new Message({ room: room, senderId: data.myId, user: data.user, text: data.text });
            const savedMsg = await newMessage.save();
            io.to(room).emit('receive_msg', { id: savedMsg._id, senderId: data.myId, user: data.user, text: data.text, isDeleted: false });
        } catch(e) {}
    });

    socket.on('delete_msg', async (data) => {
        try { await Message.findByIdAndUpdate(data.msgId, { isDeleted: true }); io.to(data.room).emit('message_deleted', data.msgId); } catch(e) {}
    });

    socket.on('game_move', (data) => {
        const room = getRoomId(data.myId, data.matchId);
        socket.to(room).emit('opponent_move', data);
    });

    socket.on('game_reset', (data) => {
        const room = getRoomId(data.myId, data.matchId);
        io.to(room).emit('game_reset');
    });
    
    // --- NOTIFICATIONS ---
    socket.on('join_notifications', (userId) => {
        socket.join(`notif_${userId}`);
    });

    // --- RAPID FIRE EVENTS ---
    socket.on('rapid_start', (data) => {
        const room = getRoomId(data.myId, data.matchId);
        io.to(room).emit('rapid_started', { question: data.question });
    });

    socket.on('rapid_vote', (data) => {
        const room = getRoomId(data.myId, data.matchId);
        socket.to(room).emit('opponent_rapid_vote', { option: data.option });
    });
});

httpServer.listen(PORT, () => { console.log(`Server running on http://127.0.0.1:${PORT}`); });