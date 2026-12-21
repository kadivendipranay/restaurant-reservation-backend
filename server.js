//D:\restaurant-reservation-backend\server.js
require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const aiRoutes = require('./src/routes/ai.routes');
const authRoutes = require('./src/routes/auth.routes');
const reservationRoutes = require('./src/routes/reservation.routes');
const tableRoutes = require('./src/routes/table.routes');
const insightsRoutes = require('./src/routes/insights.routes');
const orderRoutes = require('./src/routes/order.routes');
const authMiddleware = require('./src/middlewares/auth.middleware');
const roleMiddleware = require('./src/middlewares/role.middleware');
const Order = require('./src/models/Order');
const Payment = require('./src/models/Payment');
const app = express();
if (!process.env.MONGO_URI || !process.env.JWT_SECRET) {
  console.error('MONGO_URI or JWT_SECRET is missing from environment variables.');
  process.exit(1);
}
const allowedOrigins = [
  "https://restaurant-reservation-frontend-pli.vercel.app",
  "http://localhost:5173",
  "http://localhost:3000",
  "http://localhost:4173",
];
const paymentRoutes = require('./src/routes/payment.routes');
const {handleStripeWebhook} = require('./src/controllers/stripeWebhook.controller');
const {startPaymentReconciliation,stopPaymentReconciliation} = require('./src/services/paymentReconciliation.scheduler');
// Raw webhook body must precede JSON parsing.
app.post('/api/payments/webhook',express.raw({type:'application/json',limit:'1mb'}),handleStripeWebhook);
app.use(express.json({limit:'1mb'}));
app.use(cors({origin:(origin,callback)=>{
  if (!origin || allowedOrigins.includes(origin)) return callback(null,true);
  return callback(new Error('Not allowed by CORS'));
},credentials:true}));
app.get('/',(req,res)=>res.status(200).json({success:true,message:'ReserveDine API is running',timestamp:new Date().toISOString()}));
app.get('/api/protected',authMiddleware,(req,res)=>res.status(200).json({message:'Access granted',user:req.user}));
app.get('/api/admin-only',authMiddleware,roleMiddleware('ADMIN'),(req,res)=>res.status(200).json({message:'Admin access granted',user:req.user}));
app.use('/api/auth',authRoutes);
app.use('/api/reservations',reservationRoutes);
app.use('/api/ai',aiRoutes);
app.use('/api/tables',tableRoutes);
app.use('/api/insights',insightsRoutes);
app.use('/api/orders',orderRoutes);
app.use('/api/payments',paymentRoutes);
app.use((req,res)=>res.status(404).json({success:false,message:`Route not found: ${req.method} ${req.originalUrl}`}));
app.use((err,req,res,next)=>{
  console.error('Server error:',err.message);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({success:false,message:process.env.NODE_ENV==='production'?'Internal server error':err.message});
});
const PORT = process.env.PORT || 5000;
let server;
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Shutting down (${signal})`);
  const deadline = setTimeout(()=>{console.error('Shutdown deadline exceeded');process.exit(1);},30000);
  deadline.unref();
  try {
    const closed = new Promise((resolve,reject)=>{
      if (!server) return resolve();
      server.close(error=>error?reject(error):resolve());
    });
    await Promise.all([closed,stopPaymentReconciliation()]);
    await mongoose.disconnect();
    clearTimeout(deadline);
    if (signal === 'SIGUSR2') { process.removeListener('SIGUSR2',onRestart); process.kill(process.pid,'SIGUSR2'); }
    else process.exit(0);
  } catch(error) {console.error('Shutdown failed:',error.name);process.exit(1);}
}
const onRestart = ()=>shutdown('SIGUSR2');
process.once('SIGINT',()=>shutdown('SIGINT'));
process.once('SIGTERM',()=>shutdown('SIGTERM'));
process.once('SIGUSR2',onRestart);
mongoose.connect(process.env.MONGO_URI).then(async()=>{
  console.log('MongoDB connected successfully');
  await Order.createIndexes();
  await Payment.createIndexes();
  console.log('Order and Payment indexes verified');
  if (shuttingDown) return;
  server = app.listen(PORT,'0.0.0.0',()=>{
    console.log(`Server running on port ${PORT}`);
    if (!shuttingDown) startPaymentReconciliation();
  });
  server.on('error',error=>{console.error('HTTP server failed:',error.name);process.exit(1);});
}).catch(error=>{console.error('Backend startup failed:',error.message);process.exit(1);});
