'use strict';
// Retain the historical command while running the current multi-account UI proof.
// The old fixture assumed a single login and omitted required renderer modules.
process.env.XBT_UI_OUT ||= process.env.XBT_QA_ROOT;
require('./verify_soutijiang_ui_2513.cjs');
