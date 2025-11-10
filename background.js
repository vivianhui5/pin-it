// Background service worker

// Open side panel when extension icon is clicked
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

// Listen for messages from content script and side panel
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'pinsUpdated') {
    // Forward to side panel if it's open
    chrome.runtime.sendMessage({
      action: 'pinsUpdated',
      pins: request.pins
    }).catch(() => {
      // Side panel might not be open, that's okay
    });
  }
  return true;
});

