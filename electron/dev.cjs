// Reuse all production desktop behavior, while the dev host owns the backend.
process.env.FLUENT_EXTERNAL_SERVER = "1";
require("./main.cjs");
