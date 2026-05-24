import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
    spotifyId: {
        type: String,
        required: true,
        unique: true
    },
    displayName: String,
    
    bio: { type: String, default: "" },
    instagramHandle: { type: String, default: "" },

    // NEW: List of blocked user IDs
    blockedUsers: {
        type: [String],
        default: []
    },

    // --- NEW FIELD FOR CUSTOM QUESTIONS ---
    customQuestions: [{
        text: String,
        a: String,
        b: String,
        createdAt: { type: Date, default: Date.now }
    }],

    profileData: { type: Object, default: {} },
    musicProfile: { type: Object, default: {} },
    
    tokens: {
        accessToken: String,
        refreshToken: String,
        expiresIn: Number,
        timestamp: Number
    },
    
    lastLogin: { type: Date, default: Date.now }
}, {
    timestamps: true 
});

const User = mongoose.model('User', userSchema);

export default User;