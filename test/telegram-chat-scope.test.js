'use strict';

const assert = require("node:assert/strict");
const test = require("node:test");
const { isPrivateTelegramChat } = require("../src/telegram-chat-scope");

test("allows private chats", () => {
  assert.equal(isPrivateTelegramChat({ id: 123, type: "private" }), true);
});

test("rejects group, supergroup, channel, and missing chat types", () => {
  for (const type of ["group", "supergroup", "channel", undefined]) {
    assert.equal(isPrivateTelegramChat(type ? { id: 123, type } : { id: 123 }), false);
  }
});
