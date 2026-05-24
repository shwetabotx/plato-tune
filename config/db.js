import mongoose from 'mongoose';

const connectDB = async () => {
    try {
        // Try to connect to the MONGO_URI variable from .env
        // Fallback to local database only if variable is missing
        const conn = await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/platotune');
        
        console.log(`✅ MongoDB Connected: ${conn.connection.host}`);
    } catch (error) {
        console.error(`❌ MongoDB Connection Error: ${error.message}`);
        // Exit the application if the database fails (cannot run without it)
        process.exit(1);
    }
};

export default connectDB;