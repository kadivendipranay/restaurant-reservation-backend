use("restaurantdb_dev");

db.orders.find(
    {
        status: "PLACED",
        paymentMethod: "ONLINE",
        paymentProvider: "STRIPE",
        paymentStatus: "PENDING",
        payment: null
    },
    {
        _id: 1,
        orderNumber: 1,
        totalAmount: 1,
        currency: 1
    }
).limit(5).toArray();