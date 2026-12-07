'use strict';

function isPrivateTelegramChat(chat) {
  return Boolean(chat && chat.type === "private");
}

module.exports = { isPrivateTelegramChat };
