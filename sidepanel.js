// Side panel script for managing pins

let currentPins = [];
let scrollTimeout = null; // Track fallback timeout

// Track current tab URL to detect changes
let currentTabUrl = null;

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  loadPins();
  
  // Listen for tab updates (for ChatGPT conversation switching)
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.url && tab.active) {
      // URL changed, reload pins
      setTimeout(() => {
        loadPins();
      }, 300); // Small delay to let content script initialize
    }
  });
  
  // Listen for tab activation (when switching tabs)
  chrome.tabs.onActivated.addListener((activeInfo) => {
    setTimeout(() => {
      loadPins();
    }, 100);
  });
  
  // Periodically check for URL changes (for client-side routing like ChatGPT)
  setInterval(() => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0] && tabs[0].url !== currentTabUrl) {
        currentTabUrl = tabs[0].url;
        loadPins();
      }
    });
  }, 1000);
  
  // Listen for updates from content script
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === 'pinsUpdated') {
      currentPins = request.pins || [];
      renderPins();
    } else if (request.action === 'scrollComplete') {
      // Hide loading state when scroll completes
      if (scrollTimeout) {
        clearTimeout(scrollTimeout);
        scrollTimeout = null;
      }
      setScrollStatus(false);
    }
  });
});

function setupEventListeners() {
  document.getElementById('addPinBtn').addEventListener('click', addPin);
}

function addPin() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    
    // Check if it's a valid web page
    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('edge://')) {
      alert('This extension only works on regular web pages, not Chrome internal pages.');
      return;
    }
    
    ensureContentScript(tab.id, () => {
      chrome.tabs.sendMessage(tab.id, { action: 'addPin' }, (response) => {
        if (chrome.runtime.lastError) {
          alert('Unable to add pin. Please refresh the page and try again.');
          console.error('Error adding pin:', chrome.runtime.lastError);
        } else {
          // Pins will be updated via the message listener
          loadPins();
        }
      });
    });
  });
}


function setScrollStatus(scrolling) {
  const statusEl = document.getElementById('scrollStatus');
  const addPinBtn = document.getElementById('addPinBtn');
  const pinsList = document.getElementById('pinsList');
  
  if (scrolling) {
    statusEl.classList.add('show');
    addPinBtn.disabled = true;
    addPinBtn.style.opacity = '0.5';
    pinsList.style.pointerEvents = 'none';
    pinsList.style.opacity = '0.6';
  } else {
    statusEl.classList.remove('show');
    addPinBtn.disabled = false;
    addPinBtn.style.opacity = '1';
    pinsList.style.pointerEvents = 'auto';
    pinsList.style.opacity = '1';
  }
}

function scrollToPin(pinId) {
  // Show loading state
  setScrollStatus(true);
  
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    
    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('edge://')) {
      setScrollStatus(false);
      return;
    }
    
    ensureContentScript(tab.id, () => {
      chrome.tabs.sendMessage(tab.id, { action: 'scrollToPin', pinId: pinId }, (response) => {
        if (chrome.runtime.lastError) {
          console.error('Error scrolling to pin:', chrome.runtime.lastError);
          setScrollStatus(false);
        }
        // Note: scrollComplete message will be sent from content script when done
        // But add a fallback timeout in case message doesn't arrive
        if (scrollTimeout) {
          clearTimeout(scrollTimeout);
        }
        scrollTimeout = setTimeout(() => {
          setScrollStatus(false);
          scrollTimeout = null;
        }, 2000);
      });
    });
  });
}

function deletePin(pinId) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    
    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('edge://')) {
      return;
    }
    
    ensureContentScript(tab.id, () => {
      chrome.tabs.sendMessage(tab.id, { action: 'deletePin', pinId: pinId }, (response) => {
        if (chrome.runtime.lastError) {
          console.error('Error deleting pin:', chrome.runtime.lastError);
        }
        loadPins();
      });
    });
  });
}

function ensureContentScript(tabId, callback) {
  // First try to send a message to see if script is loaded
  chrome.tabs.sendMessage(tabId, { action: 'ping' }, (response) => {
    if (chrome.runtime.lastError) {
      // Script not loaded, inject it
      chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: ['content.js']
      }).then(() => {
        chrome.scripting.insertCSS({
          target: { tabId: tabId },
          files: ['content.css']
        }).then(() => {
          // Wait for script to initialize
          setTimeout(() => {
            callback();
          }, 200);
        }).catch(() => {
          callback();
        });
      }).catch(() => {
        callback();
      });
    } else {
      // Script is loaded
      callback();
    }
  });
}

function loadPins() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    
    // Check if it's a valid web page
    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('edge://')) {
      currentPins = [];
      renderPins();
      return;
    }
    
    ensureContentScript(tab.id, () => {
      chrome.tabs.sendMessage(tab.id, { action: 'getPins' }, (response) => {
        if (chrome.runtime.lastError) {
          console.error('Error loading pins:', chrome.runtime.lastError);
          currentPins = [];
        } else {
          currentPins = response?.pins || [];
        }
        renderPins();
      });
    });
  });
}

function renderPins() {
  const pinsList = document.getElementById('pinsList');
  
  if (currentPins.length === 0) {
    pinsList.innerHTML = `
      <div class="empty-state">
        <p>No pins yet. Scroll to a position and click "Add Pin" to create one!</p>
      </div>
    `;
    return;
  }
  
  pinsList.innerHTML = currentPins.map((pin, index) => {
    const previewText = escapeHtml(pin.preview || '');
    // Always show "show more" button if there's any preview
    // For short previews, it will show next div/next thing
    const hasPreview = pin.preview && pin.preview.trim().length > 0;
    const isLongPreview = hasPreview && pin.preview.length > 100;
    const shortPreview = isLongPreview ? pin.preview.substring(0, 100) + '...' : (pin.preview || '');
    const displayName = pin.name || `Pin ${index + 1}`;
    
    return `
    <div class="pin-item" data-pin-id="${pin.id}">
      <div class="pin-header">
        <span class="pin-name" data-pin-id="${pin.id}" contenteditable="false" title="Double-click to rename">${escapeHtml(displayName)}</span>
        <span class="pin-time">${pin.timestamp}</span>
      </div>
      <div class="pin-preview-container">
        <div class="pin-preview-short">${escapeHtml(shortPreview)}</div>
        ${hasPreview ? `
          <button class="pin-expand-btn" data-pin-id="${pin.id}">
            <span class="expand-text">Show more</span>
            <span class="collapse-text" style="display: none;">Show less</span>
          </button>
          <div class="pin-preview-full" id="preview-${pin.id}" style="display: none;">
            ${previewText}
          </div>
        ` : ''}
      </div>
      <div class="pin-actions">
        <button class="pin-delete" data-pin-id="${pin.id}">Delete</button>
      </div>
    </div>
    `;
  }).join('');
  
  pinsList.querySelectorAll('.pin-delete').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pinId = btn.dataset.pinId;
      deletePin(pinId);
    });
  });
  
  pinsList.querySelectorAll('.pin-expand-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pinId = btn.dataset.pinId;
      togglePinPreview(e, pinId);
    });
  });
  
  // Add double-click handler for renaming pins
  pinsList.querySelectorAll('.pin-name').forEach(nameEl => {
    nameEl.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const pinId = nameEl.dataset.pinId;
      startRenamingPin(nameEl, pinId);
    });
    
    nameEl.addEventListener('blur', (e) => {
      const pinId = nameEl.dataset.pinId;
      finishRenamingPin(nameEl, pinId);
    });
    
    nameEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        nameEl.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        const pinIndex = currentPins.findIndex(p => p.id === nameEl.dataset.pinId);
        if (pinIndex !== -1) {
          const pin = currentPins[pinIndex];
          nameEl.textContent = pin?.name || `Pin ${pinIndex + 1}`;
        }
        nameEl.blur();
      }
    });
  });
  
  // Add click handlers for pin items - clicking scrolls to the pin
  pinsList.querySelectorAll('.pin-item').forEach(item => {
    const pinId = item.dataset.pinId;
    let clickTimeout = null;
    
    item.addEventListener('click', (e) => {
      // Don't trigger if clicking buttons, expand area, name field, or header
      if (e.target.closest('.pin-actions') || 
          e.target.closest('.pin-expand-btn') || 
          e.target.closest('.pin-preview-full') ||
          e.target.closest('.pin-name') ||
          e.target.closest('.pin-header')) {
        return;
      }
      
      // Use a small delay to detect double-clicks
      if (clickTimeout) {
        clearTimeout(clickTimeout);
        clickTimeout = null;
        return; // Double click detected, don't scroll
      }
      
      clickTimeout = setTimeout(() => {
        scrollToPin(pinId);
        clickTimeout = null;
      }, 200);
    });
  });
}

function togglePinPreview(event, pinId) {
  if (event) {
    event.stopPropagation();
  }
  
  const fullPreview = document.getElementById(`preview-${pinId}`);
  const expandBtn = fullPreview?.previousElementSibling;
  const expandText = expandBtn?.querySelector('.expand-text');
  const collapseText = expandBtn?.querySelector('.collapse-text');
  
  if (fullPreview && expandBtn) {
    const isExpanded = fullPreview.style.display !== 'none';
    
    if (isExpanded) {
      // Collapse
      fullPreview.style.display = 'none';
      expandText.style.display = 'inline';
      collapseText.style.display = 'none';
    } else {
      // Expand - always fetch more content (next div/next thing)
      // Show loading state
      fullPreview.textContent = 'Loading more content...';
      fullPreview.style.display = 'block';
      
      // Find the pin to get scrollY
      const pin = currentPins.find(p => p.id === pinId);
      if (pin && pin.scrollY !== undefined) {
        // Check if preview is short - if so, prioritize next div content
        const isShortPreview = !pin.preview || pin.preview.length < 100;
        
        // Fetch expanded preview from content script
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          const tab = tabs[0];
          if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('edge://')) {
            // Can't fetch, just show what we have
            fullPreview.innerHTML = escapeHtml(pin.preview || '');
            fullPreview.dataset.expanded = 'true';
            expandText.style.display = 'none';
            collapseText.style.display = 'inline';
            return;
          }
          
          ensureContentScript(tab.id, () => {
            chrome.tabs.sendMessage(tab.id, { 
              action: 'getExpandedPreview', 
              scrollY: pin.scrollY,
              preferNextContent: isShortPreview // Tell content script to prioritize next div if preview is short
            }, (response) => {
              if (chrome.runtime.lastError) {
                console.error('Error getting expanded preview:', chrome.runtime.lastError);
                // Fallback to original preview
                fullPreview.innerHTML = escapeHtml(pin.preview || '');
              } else if (response && response.preview) {
                fullPreview.innerHTML = escapeHtml(response.preview);
              } else {
                fullPreview.innerHTML = escapeHtml(pin.preview || '');
              }
              fullPreview.dataset.expanded = 'true';
              expandText.style.display = 'none';
              collapseText.style.display = 'inline';
            });
          });
        });
      } else {
        // No scrollY, just show original preview
        fullPreview.innerHTML = escapeHtml(pin.preview || '');
        fullPreview.dataset.expanded = 'true';
        expandText.style.display = 'none';
        collapseText.style.display = 'inline';
      }
    }
  }
}


function startRenamingPin(nameEl, pinId) {
  nameEl.contentEditable = 'true';
  nameEl.focus();
  // Select all text
  const range = document.createRange();
  range.selectNodeContents(nameEl);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function finishRenamingPin(nameEl, pinId) {
  nameEl.contentEditable = 'false';
  const newName = nameEl.textContent.trim();
  
  if (newName === '') {
    // If empty, restore default name (Pin 1, Pin 2, etc.)
    const pinIndex = currentPins.findIndex(p => p.id === pinId);
    if (pinIndex !== -1) {
      nameEl.textContent = `Pin ${pinIndex + 1}`;
      // Clear the name from the pin object
      renamePin(pinId, '');
    }
    return;
  }
  
  // Update the pin name
  renamePin(pinId, newName);
}

function renamePin(pinId, newName) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    
    if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('edge://')) {
      return;
    }
    
    ensureContentScript(tab.id, () => {
      chrome.tabs.sendMessage(tab.id, { action: 'renamePin', pinId: pinId, name: newName }, (response) => {
        if (chrome.runtime.lastError) {
          console.error('Error renaming pin:', chrome.runtime.lastError);
        }
        loadPins();
      });
    });
  });
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

