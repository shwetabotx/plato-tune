import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema({
    room: String,          // e.g., "global_room" or "userA_userB"
    user: String,          // Display Name of the sender
    text: String,          // The message content
    timestamp: { 
        type: Date, 
        default: Date.now 
    },
    // SOFT DELETE FLAG
    isDeleted: {
        type: Boolean,
        default: false
    }
});

const Message = mongoose.model('Message', messageSchema);

export default Message;