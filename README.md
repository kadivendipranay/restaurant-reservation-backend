
# ⚙️ ReserveDine – Restaurant Management Backend

### 🍽️ Dine · Discover · Reserve

![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Express.js](https://img.shields.io/badge/Express.js-000000?style=for-the-badge&logo=express&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-47A248?style=for-the-badge&logo=mongodb&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black)
![JWT](https://img.shields.io/badge/JWT-000000?style=for-the-badge&logo=jsonwebtokens&logoColor=white)
![Stripe](https://img.shields.io/badge/Stripe-635BFF?style=for-the-badge&logo=stripe&logoColor=white)
![Render](https://img.shields.io/badge/Render-000000?style=for-the-badge&logo=render&logoColor=white)

---

## 📖 Project Overview

**ReserveDine Backend** is a RESTful API application designed to support an integrated restaurant reservation and food ordering platform.

Built using Node.js, Express.js, and MongoDB, the backend handles authentication, automated table allocation, reservation management, customer orders, Stripe payment integration, and administrative business insights.

The application implements role-based authorization and centralized business logic to support customer and administrator workflows.

---

## 🚀 Live Application

⚙️ **Backend API:**  
https://restaurant-reservation-backend-6va5.onrender.com

🌐 **Live Frontend:**  
[Explore ReserveDine](https://restaurant-reservation-frontend-pli.vercel.app/)

📂 **Frontend Repository:**  
[ReserveDine Frontend](https://github.com/kadivendipranay/restaurant-reservation-frontend)

---

## ✨ Key Features

### 🔐 Authentication & Authorization

- User registration and login
- Password hashing using bcrypt
- JWT token generation and verification
- Role-based access control (RBAC)
- Customer and administrator roles
- Protected REST API endpoints

### 📅 Reservation Management

- Create restaurant table reservations
- Retrieve customer-specific reservations
- Cancel active reservations
- Automatic table allocation based on guest count
- Duplicate reservation prevention
- Reservation date and time-slot validation
- Reservation status management
- Automatic completion of past active reservations

### 🛡️ Administrative Management

- Retrieve all customer reservations
- Reservation status filtering
- Server-side pagination
- Reservation cancellation and restoration
- Reservation completion management
- Customer order management
- Payment status monitoring
- Reservation analytics and business insights

### 🍱 Food Ordering Management

- Customer food order processing
- Order item and quantity management
- Takeaway order support
- Order amount and tax calculation
- Customer order history
- Administrative order monitoring
- Order and payment status management

### 💳 Stripe Payment Integration

- Stripe Checkout session integration
- Online payment initiation
- Secure Stripe-hosted checkout
- Payment status tracking
- Payment confirmation workflow
- Stripe webhook integration
- Payment cancellation and retry workflows

### 📊 Business Analytics

- Total reservation statistics
- Reservation status distribution
- Cancellation rate calculation
- Popular reservation time slots
- Operational insights and suggestions

### 🤖 Dining & Booking Assistant

- Interactive dining assistance
- Frequently asked question handling
- Reservation guidance
- Food recommendation support
- Restaurant booking information

---

## 🛠️ Technology Stack

| Technology | Purpose |
|------------|---------|
| 🟢 Node.js | Backend runtime environment |
| ⚙️ Express.js | REST API framework |
| 🟨 JavaScript | Backend business logic |
| 🍃 MongoDB Atlas | Cloud database |
| 🗄️ Mongoose | Database object modeling |
| 🔐 JWT | Authentication and authorization |
| 🔑 bcryptjs | Password hashing |
| 💳 Stripe | Payment gateway integration |
| 🔗 CORS | Cross-origin resource sharing |
| 🔧 dotenv | Environment configuration |
| 🔄 Nodemon | Development server |
| 🧪 Postman | API testing |
| ☁️ Render | Backend deployment |

---

## 🏗️ System Architecture

```mermaid
flowchart TD
    A[Customer / Administrator] --> B[React Frontend]
    B --> C[Express REST API]
    C --> D[Authentication Middleware]
    D --> E[Business Logic]
    E --> F[Reservation Management]
    E --> G[Order Management]
    E --> H[Analytics]
    F --> I[(MongoDB Atlas)]
    G --> I
    H --> I
    G --> J[Stripe Checkout]
    J --> K[Stripe Webhooks]
    K --> C
```

---

## 🧩 Core Business Modules

| Module | Responsibility |
|--------|----------------|
| 🔐 Authentication | Registration, login and JWT validation |
| 👤 User Management | Customer and administrator access |
| 📅 Reservations | Restaurant table booking |
| 🪑 Table Allocation | Automatic capacity-based seating |
| 📦 Orders | Food order processing |
| 💳 Payments | Stripe payment workflows |
| 📊 Analytics | Reservation statistics and insights |
| 🤖 Dining Assistant | FAQ-based dining assistance |
| 🛡️ Administration | Reservation and order management |

---

## 📂 REST API Endpoints

### 🔐 Authentication APIs

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/register` | Register a new user |
| POST | `/api/auth/login` | Authenticate user |

### 👤 Customer Reservation APIs

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/reservations` | Create reservation |
| GET | `/api/reservations/my` | Retrieve personal reservations |
| PATCH | `/api/reservations/:id/cancel` | Cancel reservation |

### 🛡️ Administrator Reservation APIs

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/reservations/all` | Retrieve all reservations |
| PATCH | `/api/reservations/admin-cancel/:id` | Cancel reservation |
| PATCH | `/api/reservations/admin-restore/:id` | Restore reservation |
| PATCH | `/api/reservations/admin-complete/:id` | Complete reservation |

### 🔎 Reservation Query Parameters

The administrator reservation API supports pagination and status filtering.

```http
GET /api/reservations/all?page=1&limit=5&status=ACTIVE
```

Supported reservation statuses:

- 🟢 ACTIVE
- 🔴 CANCELLED
- 🔵 COMPLETED

### 🤖 Dining Assistant API

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/ai/chat` | Process dining and booking queries |

### 📦 Order & Payment APIs

The backend also includes API workflows for:

- Customer order creation
- Customer order history
- Administrative order management
- Stripe Checkout session creation
- Payment status verification
- Stripe webhook processing
- Payment retry and cancellation

---

## 🗄️ Database Design

The application uses MongoDB with Mongoose for persistent data storage.

### Core Data Entities

| Entity | Responsibility |
|--------|----------------|
| 👤 User | Customer accounts, credentials and roles |
| 🪑 Table | Restaurant table number and seating capacity |
| 📅 Reservation | Booking date, time slot, guests and status |
| 📦 Order | Customer food orders and order details |
| 💳 Payment Information | Payment references and transaction status |

### Reservation Business Rules

- Table allocation based on seating capacity
- Prevention of conflicting table reservations
- Duplicate customer booking prevention
- Reservation date and time-slot validation
- Reservation lifecycle management

---

## 🔒 Security Implementation

- ✔️ Password hashing
- ✔️ JWT-based authentication
- ✔️ Role-based authorization
- ✔️ Protected API routes
- ✔️ Environment-based secret management
- ✔️ Request validation
- ✔️ Stripe-hosted payment processing
- ✔️ Cross-origin request configuration

Sensitive credentials must be stored in environment variables and must never be committed to the repository.

---

## 🔄 Payment Workflow

```mermaid
sequenceDiagram
    participant U as Customer
    participant F as Frontend
    participant B as Backend
    participant S as Stripe
    participant D as MongoDB

    U->>F: Place food order
    F->>B: Submit order
    B->>D: Store order details
    B->>S: Create Checkout session
    S-->>B: Checkout session URL
    B-->>F: Return Checkout URL
    F->>S: Redirect customer
    U->>S: Complete payment
    S->>B: Send payment webhook
    B->>D: Update payment status
    F->>B: Request latest order status
    B-->>F: Return payment status
```

The payment workflow is designed to use server-side payment confirmation rather than relying solely on frontend redirects.

---

## ⚙️ Getting Started

### 📌 Prerequisites

- Node.js
- npm
- Git
- MongoDB Atlas account or local MongoDB
- Stripe test account

### 1️⃣ Clone the Repository

```bash
git clone https://github.com/kadivendipranay/restaurant-reservation-backend.git
cd restaurant-reservation-backend
```

### 2️⃣ Install Dependencies

```bash
npm install
```

### 3️⃣ Configure Environment Variables

Create a `.env` file in the root directory.

```env
PORT=5000
MONGO_URI=your_mongodb_connection_string
JWT_SECRET=your_secure_jwt_secret
```

Configure the Stripe secret key, webhook signing secret, and frontend URL using the environment variable names defined in the application source code.

Use Stripe test credentials for local development.

> ⚠️ Never expose or commit actual database credentials,
> JWT secrets, Stripe secret keys, or webhook secrets.

### 4️⃣ Start Development Server

```bash
npm run dev
```

### 5️⃣ Start Production Server

```bash
npm start
```

The local backend server runs at:

```text
http://localhost:5000
```

---

## 🧪 API Testing

The REST APIs can be tested using Postman.

For protected endpoints, include the JWT token in the request header.

```http
Authorization: Bearer YOUR_JWT_TOKEN
Content-Type: application/json
```

### Example Reservation Request

```json
{
  "date": "2027-01-15",
  "timeSlot": "19:00",
  "guests": 4
}
```

Endpoint:

```http
POST /api/reservations
```

---

## ☁️ Cloud Deployment

| Component | Platform |
|-----------|----------|
| 🖥️ Frontend | Vercel |
| ⚙️ Backend | Render |
| 🗄️ Database | MongoDB Atlas |
| 💳 Payment Gateway | Stripe |
| 📂 Version Control | GitHub |

---

## 🌟 Engineering Highlights

- ✔️ RESTful backend architecture
- ✔️ Modular business logic
- ✔️ Secure authentication and authorization
- ✔️ Automated restaurant table allocation
- ✔️ Reservation conflict prevention
- ✔️ Food ordering and payment workflows
- ✔️ Stripe Checkout and webhook integration
- ✔️ Administrative analytics
- ✔️ Cloud database integration
- ✔️ Full-stack application deployment

---

## 📌 Development Status

- Core reservation functionality implemented
- Food ordering functionality implemented
- Stripe payment integration implemented
- Payment synchronization requires end-to-end verification
- Automated test coverage and production hardening are ongoing

---

## 🔮 Future Enhancements

- ⚡ Real-time order tracking using WebSockets
- 🧪 Automated unit and integration testing
- 📚 Swagger / OpenAPI documentation
- 🚦 API rate limiting
- 📋 Structured application logging
- 📧 Email and SMS notifications
- 🐳 Docker containerization
- 🔄 CI/CD pipeline integration
- 🚀 Performance optimization

---

## 👨‍💻 Author

### Kadivendi Pranay Kumar

**Software Developer | Java | Spring Boot | Node.js | React | REST APIs**

[![GitHub](https://img.shields.io/badge/GitHub-View_Profile-181717?style=for-the-badge&logo=github)](https://github.com/kadivendipranay)

---

<div align="center">

### 🍽️ ReserveDine

**Dine · Discover · Reserve**

⭐ If you find this project interesting, consider giving the repository a star!

**Designed to demonstrate practical full-stack software engineering.**

</div>
