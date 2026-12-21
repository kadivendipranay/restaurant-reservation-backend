use("restaurantdb_dev");

db.payments.find({
    paymentEngine: "JAVA",
    livemode: false
}).toArray();