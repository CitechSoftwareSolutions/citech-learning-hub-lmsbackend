const express = require("express");
const router = express.Router();
const { listBatches } = require("../controllers/batches.controller");

router.get("/", listBatches);

module.exports = router;
