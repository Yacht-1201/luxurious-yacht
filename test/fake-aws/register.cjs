'use strict';

// Keep the AWS test double selected even after npm ci installs the real SDK.
const Module = require('node:module');
const path = require('node:path');
const load = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === '@aws-sdk/client-bedrock-runtime') {
    request = path.join(__dirname, 'node_modules', '@aws-sdk', 'client-bedrock-runtime');
  }
  return load.call(this, request, parent, isMain);
};
