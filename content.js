// Content script for pinning scroll positions

let pins = [];
let pinCounter = 0;
let isReady = false;
let isScrolling = false;
let scrollTimeout = null;
let scrollAbortController = null; // Track if scroll should be aborted
let scrollPromise = null; // Track current scroll operation
let savePinsPromise = null; // Track current save operation
let addPinDebounceTimeout = null; // Debounce rapid addPin calls
let currentPageKey = null; // Key for current page (conversation ID for ChatGPT, URL for others)

// Initialize: Load existing pins for this page
function initialize() {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize);
    return;
  }
  
  // Check if chrome.storage is available
  if (!chrome || !chrome.storage || !chrome.storage.local) {
    console.warn('chrome.storage is not available, using in-memory storage');
    pins = [];
    pinCounter = 0;
    isReady = true;
    return;
  }
  
  try {
    // Double-check before calling
    if (typeof chrome.storage.local.get !== 'function') {
      console.warn('chrome.storage.local.get is not a function');
      pins = [];
      pinCounter = 0;
      isReady = true;
      return;
    }
    
    chrome.storage.local.get(['pins'], (result) => {
      try {
        if (chrome.runtime.lastError) {
          console.error('Error loading pins:', chrome.runtime.lastError);
          pins = [];
          pinCounter = 0;
          isReady = true;
          return;
        }
        
        const pageKey = getPageKey();
        currentPageKey = pageKey;
        console.log('Loading pins for page key:', pageKey);
        pins = result?.pins?.[pageKey] || [];
        pinCounter = pins.length;
        isReady = true;
        updateSidePanel();
      } catch (error) {
        console.error('Error processing loaded pins:', error);
        pins = [];
        pinCounter = 0;
        isReady = true;
      }
    });
  } catch (error) {
    console.error('Error initializing:', error);
    pins = [];
    pinCounter = 0;
    isReady = true;
  }
}

// Get page key (conversation ID for ChatGPT, full URL for others)
function getPageKey() {
  const url = window.location.href;
  
  // Check if this is ChatGPT
  if (url.includes('chat.openai.com') || url.includes('chatgpt.com')) {
    // Extract conversation ID from URL
    // ChatGPT URLs look like: https://chat.openai.com/c/conversation-id or https://chatgpt.com/c/conversation-id
    const match = url.match(/\/c\/([a-f0-9-]+)/);
    if (match && match[1]) {
      return `chatgpt-${match[1]}`;
    }
    // Fallback: try to get from pathname
    const pathMatch = window.location.pathname.match(/\/c\/([a-f0-9-]+)/);
    if (pathMatch && pathMatch[1]) {
      return `chatgpt-${pathMatch[1]}`;
    }
  }
  
  // For other pages, use full URL
  return url;
}

// Watch for URL changes (for ChatGPT client-side routing)
let lastUrl = window.location.href;
function checkUrlChange() {
  const currentUrl = window.location.href;
  if (currentUrl !== lastUrl) {
    lastUrl = currentUrl;
    const newPageKey = getPageKey();
    if (newPageKey !== currentPageKey) {
      console.log('Page changed, reloading pins. Old key:', currentPageKey, 'New key:', newPageKey);
      currentPageKey = newPageKey;
      initialize();
    }
  }
}

// Check for URL changes periodically (ChatGPT uses client-side routing)
setInterval(checkUrlChange, 500);

// Also listen for popstate events
window.addEventListener('popstate', () => {
  setTimeout(checkUrlChange, 100);
});

// Start initialization
currentPageKey = getPageKey();
initialize();

// Listen for messages from side panel
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // Handle ping for checking if script is loaded (synchronous)
  if (request.action === 'ping') {
    sendResponse({ ready: true });
    return false; // Synchronous response, don't keep channel open
  }
  
  // Handle getPins (synchronous)
  if (request.action === 'getPins') {
    sendResponse({ pins: pins });
    return false; // Synchronous response
  }
  
  // Handle getExpandedPreview (async)
  if (request.action === 'getExpandedPreview') {
    // Find the pin to get more context
    const pin = pins.find(p => p.scrollY === request.scrollY || Math.abs(p.scrollY - request.scrollY) < 10);
    const preferNextContent = request.preferNextContent || false; // If true, prioritize next div over current element
    
    if (pin) {
      // Try to get expanded preview at current scroll position
      // First, try to find element using stored selectors
      let element = null;
      
      // Try ChatGPT element first
      if (pin.chatgptDataStart !== undefined) {
        element = document.querySelector(`[data-start="${pin.chatgptDataStart}"]`);
      }
      
      // Try element selector
      if (!element && pin.elementSelector) {
        try {
          element = document.querySelector(pin.elementSelector);
        } catch (e) {
          console.error('Error with element selector:', e);
        }
      }
      
      // If we found an element, get more content
      if (element) {
        if (preferNextContent) {
          // For short previews, prioritize next div/next content
          const moreText = getMoreContent(element);
          if (moreText) {
            // Show next content prominently
            const currentText = extractTextFromElement(element, false);
            let expandedPreview = currentText;
            if (moreText) {
              expandedPreview += '\n\n--- Next Content ---\n\n' + moreText;
            }
            sendResponse({ preview: expandedPreview });
            return false;
          } else {
            // No next content found, show full current element
            const text = extractTextFromElement(element, true);
            sendResponse({ preview: text });
            return false;
          }
        } else {
          // Normal flow: get full text from current element + next content
          const text = extractTextFromElement(element, true);
          const moreText = getMoreContent(element);
          let expandedPreview = text;
          if (moreText) {
            expandedPreview += '\n\n--- Next Content ---\n\n' + moreText;
          }
          sendResponse({ preview: expandedPreview });
          return false;
        }
      }
    }
    
    // Fallback: get preview at current viewport (might not match exactly)
    const expandedPreview = getTextPreview(request.scrollY, true);
    sendResponse({ preview: expandedPreview });
    return false;
  }
  
  // Make sure we're initialized for other actions
  if (!isReady) {
    initialize();
  }
  
  // For async actions, call sendResponse immediately and return false
  // Don't keep channel open - these operations don't need responses
  try {
    if (request.action === 'addPin') {
      addPin();
      sendResponse({ success: true });
      return false;
    } else if (request.action === 'scrollToPin') {
      scrollToPin(request.pinId).catch(err => console.error('Error scrolling to pin:', err));
      sendResponse({ success: true });
      return false;
    } else if (request.action === 'scrollToBottom') {
      scrollToBottom().catch(err => console.error('Error scrolling to bottom:', err));
      sendResponse({ success: true });
      return false;
    } else if (request.action === 'deletePin') {
      deletePin(request.pinId).catch(err => console.error('Error deleting pin:', err));
      sendResponse({ success: true });
      return false;
    } else if (request.action === 'renamePin') {
      renamePin(request.pinId, request.name).catch(err => console.error('Error renaming pin:', err));
      sendResponse({ success: true });
      return false;
    } else {
      sendResponse({ success: false, error: 'Unknown action' });
      return false;
    }
  } catch (error) {
    console.error('Error handling message:', error);
    sendResponse({ success: false, error: error.message });
    return false;
  }
});

function findScrollableElement() {
  // Find the actual scrollable element
  // Check common scrollable containers
  const candidates = [
    document.documentElement,
    document.body,
    document.querySelector('main'),
    document.querySelector('[role="main"]'),
    document.querySelector('article'),
    document.querySelector('.main-content'),
    document.querySelector('#main'),
    document.querySelector('[class*="scroll"]'),
    document.querySelector('[class*="content"]'),
  ];
  
  // First, check if any candidate is actually scrollable and has scroll position
  for (const el of candidates) {
    if (el && (el.scrollHeight > el.clientHeight)) {
      // If it has a scroll position, prioritize it
      if (el.scrollTop > 0) {
        return el;
      }
    }
  }
  
  // If none have scroll position, return the first scrollable one
  for (const el of candidates) {
    if (el && (el.scrollHeight > el.clientHeight)) {
      return el;
    }
  }
  
  // Try to find scrollable elements by checking overflow styles
  const allElements = document.querySelectorAll('*');
  let bestMatch = null;
  let bestScrollTop = 0;
  
  for (const el of allElements) {
    const style = window.getComputedStyle(el);
    const isScrollable = (style.overflow === 'auto' || style.overflow === 'scroll' || 
                         style.overflowY === 'auto' || style.overflowY === 'scroll') &&
                        el.scrollHeight > el.clientHeight;
    
    if (isScrollable && el.scrollTop > bestScrollTop) {
      bestScrollTop = el.scrollTop;
      bestMatch = el;
    }
  }
  
  if (bestMatch) {
    return bestMatch;
  }
  
  // Default to window/document
  return document.documentElement;
}

function getChatGPTPosition() {
  // ChatGPT uses data-start and data-end attributes for virtualized scrolling
  // Find the element currently visible at the TOP of the viewport (not center)
  // This is more accurate for "where the user is looking"
  const viewportTop = 50; // Check near the top of viewport
  const elementAtTop = document.elementFromPoint(window.innerWidth / 2, viewportTop);
  
  if (!elementAtTop) {
    console.log('No element found at viewport top');
    return null;
  }
  
  // Walk up the DOM tree to find element with data-start
  let current = elementAtTop;
  let bestMatch = null;
  let bestMatchTop = Infinity;
  
  while (current && current !== document.body) {
    if (current.hasAttribute && current.hasAttribute('data-start')) {
      const dataStart = parseInt(current.getAttribute('data-start'), 10);
      const dataEnd = parseInt(current.getAttribute('data-end'), 10);
      if (!isNaN(dataStart)) {
        const rect = current.getBoundingClientRect();
        // Find the element closest to the top of viewport
        if (rect.top < bestMatchTop && rect.top >= -200) { // Allow more margin above viewport
          bestMatchTop = rect.top;
          bestMatch = {
            type: 'chatgpt',
            dataStart: dataStart,
            dataEnd: dataEnd,
            element: current,
            viewportOffset: rect.top // How far from top of viewport
          };
        }
      }
    }
    current = current.parentElement;
  }
  
  if (bestMatch) {
    console.log('Found ChatGPT position at top of viewport:', bestMatch);
    return bestMatch;
  }
  
  console.log('No element with data-start found in viewport');
  return null;
}

function getElementAtViewportTop() {
  // Find the element currently at the top of the viewport
  // This gives us a reliable anchor point
  const viewportTop = 50;
  const elementAtTop = document.elementFromPoint(window.innerWidth / 2, viewportTop);
  
  if (!elementAtTop) return null;
  
  // Walk up to find a meaningful element (not just text nodes)
  let current = elementAtTop;
  while (current && current !== document.body) {
    // Prefer elements with IDs, classes, or are block-level
    if (current.id || 
        (current.className && current.className.length > 0) ||
        ['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'MAIN', 'LI'].includes(current.tagName)) {
      const rect = current.getBoundingClientRect();
      return {
        element: current,
        viewportOffset: rect.top,
        selector: generateSelector(current)
      };
    }
    current = current.parentElement;
  }
  
  return null;
}

function escapeCSSSelector(str) {
  // Escape special characters in CSS selectors
  return str.replace(/([!"#$%&'()*+,.\/:;<=>?@[\\\]^`{|}~])/g, '\\$1');
}

function generateSelector(element) {
  // Generate a more specific selector for the element
  if (element.id) {
    return `#${escapeCSSSelector(element.id)}`;
  }
  
  // Try to build a more specific selector using multiple classes
  if (element.className && typeof element.className === 'string') {
    const classes = element.className.split(' ').filter(c => c.length > 0 && !c.includes('\\'));
    if (classes.length > 0) {
      // Use multiple classes to make it more specific
      if (classes.length >= 2) {
        const class1 = escapeCSSSelector(classes[0]);
        const class2 = escapeCSSSelector(classes[1]);
        return `${element.tagName.toLowerCase()}[class*="${class1}"][class*="${class2}"]`;
      } else {
        const firstClass = escapeCSSSelector(classes[0]);
        return `${element.tagName.toLowerCase()}[class*="${firstClass}"]`;
      }
    }
  }
  
  // Try to use parent context to make it more specific
  if (element.parentElement) {
    const parent = element.parentElement;
    let parentSelector = '';
    
    if (parent.id) {
      parentSelector = `#${escapeCSSSelector(parent.id)}`;
    } else if (parent.className && typeof parent.className === 'string') {
      const parentClasses = parent.className.split(' ').filter(c => c.length > 0);
      if (parentClasses.length > 0) {
        parentSelector = `${parent.tagName.toLowerCase()}[class*="${escapeCSSSelector(parentClasses[0])}"]`;
      }
    }
    
    if (parentSelector) {
      const siblings = Array.from(parent.children);
      const index = siblings.indexOf(element);
      return `${parentSelector} > ${element.tagName.toLowerCase()}:nth-child(${index + 1})`;
    }
  }
  
  return element.tagName.toLowerCase();
}

function generateSelectorForContainer(container) {
  // Generate selector for scroll container
  if (container === window || container === document.documentElement || container === document.body) {
    return 'window'; // Special marker for window/document
  }
  
  if (container && container.nodeType === 1) { // Element node
    return generateSelector(container);
  }
  
  return null;
}

function getScrollableContainer() {
  // Find the actual scrollable container
  // Check ALL possible scroll containers and pick the one with the highest scrollTop
  let bestContainer = null;
  let bestScrollY = 0;
  
  // Check window scroll
  const windowScroll = window.pageYOffset || window.scrollY || 0;
  if (windowScroll > bestScrollY) {
    bestScrollY = windowScroll;
    bestContainer = window;
    console.log('Window scroll:', windowScroll);
  }
  
  // Check document element scroll
  const docScroll = document.documentElement.scrollTop || 0;
  if (docScroll > bestScrollY) {
    bestScrollY = docScroll;
    bestContainer = document.documentElement;
    console.log('DocumentElement scroll:', docScroll);
  }
  
  // Check body scroll
  const bodyScroll = document.body.scrollTop || 0;
  if (bodyScroll > bestScrollY) {
    bestScrollY = bodyScroll;
    bestContainer = document.body;
    console.log('Body scroll:', bodyScroll);
  }
  
  // Check scrollable element found by findScrollableElement
  const scrollableEl = findScrollableElement();
  if (scrollableEl && scrollableEl !== document.documentElement && scrollableEl !== document.body) {
    const scrollTop = scrollableEl.scrollTop || 0;
    const maxScroll = scrollableEl.scrollHeight - scrollableEl.clientHeight;
    
    if (maxScroll > 0 && scrollTop > bestScrollY) {
      bestScrollY = scrollTop;
      bestContainer = scrollableEl;
      console.log('Scrollable element scroll:', scrollTop, 'element:', scrollableEl);
    }
  }
  
  // Last resort: try to find ANY scrollable element by checking all elements
  // Check elements with overflow styles first (more likely to be scroll containers)
  const allElements = Array.from(document.querySelectorAll('*'));
  // Sort by scrollTop descending to prioritize elements that are actually scrolled
  allElements.sort((a, b) => (b.scrollTop || 0) - (a.scrollTop || 0));
  
  for (const el of allElements) {
    if (el === document.documentElement || el === document.body) continue; // Already checked
    
    const style = window.getComputedStyle(el);
    const hasOverflow = style.overflow === 'auto' || style.overflow === 'scroll' || 
                        style.overflowY === 'auto' || style.overflowY === 'scroll';
    const isScrollable = el.scrollHeight > el.clientHeight;
    const scrollTop = el.scrollTop || 0;
    
    if (isScrollable && (hasOverflow || scrollTop > 0) && scrollTop > bestScrollY) {
      bestScrollY = scrollTop;
      bestContainer = el;
      console.log('Found scroll in element:', el, 'scrollTop:', scrollTop, 'hasOverflow:', hasOverflow);
      break; // We sorted by scrollTop, so first match is best
    }
  }
  
  if (bestContainer) {
    console.log('✅ Selected scroll container:', bestContainer, 'scrollY:', bestScrollY);
    return {
      container: bestContainer,
      scrollY: bestScrollY
    };
  }
  
  console.log('⚠️ No scroll position found, returning 0');
  return {
    container: null,
    scrollY: 0
  };
}

function getScrollPosition() {
  const scrollInfo = getScrollableContainer();
  const actualScrollY = scrollInfo.scrollY;
  const scrollContainer = scrollInfo.container;
  
  console.log('Current scroll position:', actualScrollY, 'px');
  console.log('Scroll container:', scrollContainer);
  console.log('window.scrollY:', window.scrollY, 'pageYOffset:', window.pageYOffset);
  console.log('documentElement.scrollTop:', document.documentElement.scrollTop);
  console.log('body.scrollTop:', document.body.scrollTop);
  
  // First, check if this is ChatGPT with data-start/data-end
  const chatgptPos = getChatGPTPosition();
  if (chatgptPos) {
    console.log('Using ChatGPT position:', chatgptPos);
    // For ChatGPT, we mainly rely on data-start, but store a pixel estimate
    const pixelPos = actualScrollY + (chatgptPos.viewportOffset || 0);
    return {
      scrollY: pixelPos,
      chatgptDataStart: chatgptPos.dataStart,
      chatgptDataEnd: chatgptPos.dataEnd,
      viewportOffset: chatgptPos.viewportOffset || 0,
      scrollContainer: scrollContainer
    };
  }
  
  // For other pages, if we have a scroll container, just use its scrollTop directly
  // Don't add viewport offset - that's only for element-based scrolling
  if (scrollContainer) {
    console.log('Using scroll container position directly:', actualScrollY, 'px');
    return {
      scrollY: actualScrollY,
      scrollContainer: scrollContainer
    };
  }
  
  // If no scroll container, try to find element at top of viewport
  const topElement = getElementAtViewportTop();
  if (topElement) {
    // For window scrolling, we might need to calculate position differently
    const scrollY = actualScrollY + topElement.viewportOffset;
    console.log('Using element at viewport top:', topElement.selector, 'windowScroll:', actualScrollY, 'offset:', topElement.viewportOffset, 'total:', scrollY);
    return {
      scrollY: scrollY,
      elementSelector: topElement.selector,
      viewportOffset: topElement.viewportOffset,
      scrollContainer: scrollContainer
    };
  }
  
  // Fallback: use detected scroll position
  console.log('Using detected scroll position only:', actualScrollY, 'px');
  return { 
    scrollY: actualScrollY,
    scrollContainer: scrollContainer
  };
}

function addPin() {
  // Debounce rapid calls - wait for any pending scroll to complete first
  if (addPinDebounceTimeout) {
    clearTimeout(addPinDebounceTimeout);
  }
  
  // Wait for any ongoing scroll to complete before adding pin
  if (scrollPromise) {
    scrollPromise.then(() => {
      addPinDebounceTimeout = setTimeout(() => {
        doAddPin().catch(err => console.error('Error in doAddPin:', err));
      }, 100);
    }).catch(() => {
      addPinDebounceTimeout = setTimeout(() => {
        doAddPin().catch(err => console.error('Error in doAddPin:', err));
      }, 100);
    });
    return;
  }
  
  addPinDebounceTimeout = setTimeout(() => {
    doAddPin().catch(err => console.error('Error in doAddPin:', err));
  }, 100);
}

async function doAddPin() {
  // Wait for any ongoing save operation
  if (savePinsPromise) {
    await savePinsPromise;
  }
  
  const positionData = getScrollPosition();
  const scrollY = positionData.scrollY || 0;
  const pinId = `pin-${Date.now()}-${pinCounter++}`;
  
  // Get a preview of the content at this position
  const preview = getTextPreview(scrollY);
  
  const pin = {
    id: pinId,
    scrollY: scrollY,
    preview: preview,
    timestamp: new Date().toLocaleTimeString()
  };
  
  // Add ChatGPT-specific data if available
  if (positionData.chatgptDataStart !== undefined) {
    pin.chatgptDataStart = positionData.chatgptDataStart;
    pin.chatgptDataEnd = positionData.chatgptDataEnd;
    pin.viewportOffset = positionData.viewportOffset || 0;
    console.log('✅ Pin saved with ChatGPT data-start:', pin.chatgptDataStart, 'scrollY:', scrollY);
  } else if (positionData.elementSelector) {
    // Add element selector if available (for non-ChatGPT pages)
    pin.elementSelector = positionData.elementSelector;
    pin.viewportOffset = positionData.viewportOffset || 0;
    console.log('✅ Pin saved with element selector:', pin.elementSelector, 'scrollY:', scrollY);
  } else {
    console.log('⚠️ Pin saved with pixel position only:', scrollY);
  }
  
  // Store scroll container info if available (important for pages with custom scroll containers)
  if (positionData.scrollContainer) {
    pin.scrollContainerSelector = generateSelectorForContainer(positionData.scrollContainer);
    console.log('Stored scroll container selector:', pin.scrollContainerSelector);
  }
  
  pins.push(pin);
  await savePins();
  updateSidePanel();
  
  // Visual feedback
  showPinIndicator(scrollY);
  
  console.log('Pin added:', pin);
}

function getTextPreview(scrollY, includeMore = false) {
  // First, try to get ChatGPT element if available
  const chatgptPos = getChatGPTPosition();
  if (chatgptPos && chatgptPos.element) {
    const text = extractTextFromElement(chatgptPos.element, includeMore);
    if (text) {
      // If including more, also get next sibling or parent content
      if (includeMore) {
        const moreText = getMoreContent(chatgptPos.element);
        return text + (moreText ? '\n\n' + moreText : '');
      }
      return text;
    }
  }
  
  // Try to find content elements at the top of viewport (where user is looking)
  const viewportTop = 100; // Check near top of viewport
  const centerX = window.innerWidth / 2;
  let foundElement = null;
  
  // Priority order: headings, paragraphs, articles, code blocks, lists
  const contentSelectors = [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', // Headings first
    'p', 'blockquote', // Paragraphs
    'article', 'section', 'main', // Content containers
    'pre', 'code', // Code blocks
    'li', 'td', 'th', // List items and table cells
    'div[class*="message"]', 'div[class*="content"]', // Common content divs
  ];
  
  // Try each selector type
  for (const selector of contentSelectors) {
    const elements = document.querySelectorAll(selector);
    for (const el of elements) {
      const rect = el.getBoundingClientRect();
      // Check if element is visible and near the top of viewport
      if (rect.top >= -50 && rect.top < viewportTop + 200 && 
          rect.left >= 0 && rect.left < window.innerWidth &&
          rect.width > 0 && rect.height > 0) {
        const text = extractTextFromElement(el, includeMore);
        if (text && text.length > 20) {
          foundElement = el;
          if (!includeMore) {
            return text;
          }
          // If including more, get additional content
          const moreText = getMoreContent(el);
          return text + (moreText ? '\n\n' + moreText : '');
        }
      }
    }
  }
  
  // Fallback: use elementFromPoint at top of viewport
  const elementAtTop = document.elementFromPoint(centerX, viewportTop);
  if (elementAtTop) {
    // Walk up the DOM to find a meaningful content element
    let current = elementAtTop;
    for (let i = 0; i < 5 && current; i++) {
      const text = extractTextFromElement(current, includeMore);
      if (text && text.length > 20) {
        if (!includeMore) {
          return text;
        }
        const moreText = getMoreContent(current);
        return text + (moreText ? '\n\n' + moreText : '');
      }
      current = current.parentElement;
    }
  }
  
  // Last resort: find any visible text element
  const allElements = document.elementsFromPoint(centerX, viewportTop);
  for (const el of allElements) {
    const text = extractTextFromElement(el, includeMore);
    if (text && text.length > 20) {
      if (!includeMore) {
        return text;
      }
      const moreText = getMoreContent(el);
      return text + (moreText ? '\n\n' + moreText : '');
    }
  }
  
  return `Position ${Math.round(scrollY)}px`;
}

function getMoreContent(element) {
  if (!element) return '';
  
  let moreText = '';
  const collectedTexts = [];
  
  // Strategy 1: Try to get next sibling elements (up to 3)
  let nextSibling = element.nextElementSibling;
  let attempts = 0;
  while (nextSibling && attempts < 5) {
    const siblingText = extractTextFromElement(nextSibling, false);
    if (siblingText && siblingText.length > 20) {
      collectedTexts.push(siblingText);
      // Collect up to 3 siblings
      if (collectedTexts.length >= 3) break;
    }
    nextSibling = nextSibling.nextElementSibling;
    attempts++;
  }
  
  // Strategy 2: If no next sibling, try parent container's other children
  if (collectedTexts.length === 0 && element.parentElement) {
    const parent = element.parentElement;
    const siblings = Array.from(parent.children);
    const currentIndex = siblings.indexOf(element);
    
    // Get next siblings in parent (up to 3)
    if (currentIndex >= 0) {
      for (let i = currentIndex + 1; i < siblings.length && collectedTexts.length < 3; i++) {
        const nextEl = siblings[i];
        const siblingText = extractTextFromElement(nextEl, false);
        if (siblingText && siblingText.length > 20) {
          collectedTexts.push(siblingText);
        }
      }
    }
  }
  
  // Strategy 3: For ChatGPT, try to find next message with higher data-start
  if (collectedTexts.length === 0 && element.hasAttribute && element.hasAttribute('data-start')) {
    const currentDataStart = parseInt(element.getAttribute('data-start'), 10);
    if (!isNaN(currentDataStart)) {
      // Find next element with data-start
      const allElements = document.querySelectorAll('[data-start]');
      let nextElement = null;
      let minDiff = Infinity;
      
      for (const el of allElements) {
        const elStart = parseInt(el.getAttribute('data-start'), 10);
        if (!isNaN(elStart) && elStart > currentDataStart) {
          const diff = elStart - currentDataStart;
          if (diff < minDiff && diff < 100) { // Only get nearby elements
            minDiff = diff;
            nextElement = el;
          }
        }
      }
      
      if (nextElement) {
        const nextText = extractTextFromElement(nextElement, false);
        if (nextText && nextText.length > 20) {
          collectedTexts.push(nextText);
        }
      }
    }
  }
  
  // Strategy 4: Try to find next div/section/article in the DOM
  if (collectedTexts.length === 0) {
    // Walk up to find a container, then get its next sibling
    let current = element;
    for (let i = 0; i < 3 && current; i++) {
      if (current.parentElement) {
        const parent = current.parentElement;
        const siblings = Array.from(parent.children);
        const currentIndex = siblings.indexOf(current);
        
        if (currentIndex >= 0 && currentIndex < siblings.length - 1) {
          // Try next few siblings
          for (let j = currentIndex + 1; j < siblings.length && j < currentIndex + 4; j++) {
            const nextEl = siblings[j];
            const tagName = nextEl.tagName?.toLowerCase();
            // Prefer content elements
            if (['div', 'section', 'article', 'p', 'li'].includes(tagName)) {
              const nextText = extractTextFromElement(nextEl, false);
              if (nextText && nextText.length > 20) {
                collectedTexts.push(nextText);
                if (collectedTexts.length >= 2) break;
              }
            }
          }
        }
        
        if (collectedTexts.length > 0) break;
        current = parent;
      } else {
        break;
      }
    }
  }
  
  // Combine all collected texts
  if (collectedTexts.length > 0) {
    moreText = collectedTexts.join('\n\n---\n\n');
  }
  
  return cleanText(moreText, 800); // Increased limit for more content
}

function extractTextFromElement(element, includeMore = false) {
  if (!element) return '';
  
  // Skip script, style, and other non-content elements
  const tagName = element.tagName?.toLowerCase();
  if (['script', 'style', 'noscript', 'meta', 'link', 'head'].includes(tagName)) {
    return '';
  }
  
  const maxLength = includeMore ? 500 : 400; // Get more text initially to ensure "show more" appears
  
  // For code blocks, preserve formatting
  if (tagName === 'pre' || tagName === 'code') {
    const text = element.textContent || element.innerText || '';
    return cleanText(text, maxLength);
  }
  
  // For headings, get the heading text
  if (tagName && tagName.match(/^h[1-6]$/)) {
    const text = element.textContent || element.innerText || '';
    return cleanText(text, includeMore ? 200 : 100);
  }
  
  // For paragraphs and other content, get text but exclude nested interactive elements
  const clone = element.cloneNode(true);
  
  // Remove script, style, and interactive elements
  const toRemove = clone.querySelectorAll('script, style, noscript, button, a, input, select, textarea, nav, header, footer, aside');
  toRemove.forEach(el => el.remove());
  
  // Get text content
  let text = clone.textContent || clone.innerText || element.textContent || element.innerText || '';
  
  // If element has direct text, prefer that (less nested)
  if (element.childNodes.length > 0) {
    let directText = '';
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        directText += node.textContent;
      }
    }
    if (directText.trim().length > 10) {
      text = directText;
    }
  }
  
  return cleanText(text, maxLength);
}

function cleanText(text, maxLength = 150) {
  if (!text) return '';
  
  // Normalize whitespace
  text = text.replace(/\s+/g, ' ').trim();
  
  // Remove excessive newlines and spaces
  text = text.replace(/\n\s*\n\s*\n/g, '\n\n');
  
  // Truncate to max length, trying to break at word boundary
  if (text.length > maxLength) {
    text = text.substring(0, maxLength);
    // Try to break at last space, period, or newline
    const lastSpace = Math.max(
      text.lastIndexOf(' '),
      text.lastIndexOf('.'),
      text.lastIndexOf('\n')
    );
    if (lastSpace > maxLength * 0.7) {
      text = text.substring(0, lastSpace + 1);
    }
    text = text.trim() + '...';
  }
  
  return text;
}

function waitForContent(container, abortSignal, maxWait = 1500) {
  return new Promise((resolve) => {
    if (abortSignal && abortSignal.aborted) {
      resolve(false);
      return;
    }
    
    let attempts = 0;
    const maxAttempts = maxWait / 50;
    
    const check = () => {
      if (abortSignal && abortSignal.aborted) {
        resolve(false);
        return;
      }
      
      attempts++;
      
      // Check if viewport has visible content
      const viewportCenter = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2);
      const hasVisibleContent = viewportCenter && 
        viewportCenter !== document.body && 
        viewportCenter !== document.documentElement &&
        viewportCenter.offsetParent !== null;
      
      if (hasVisibleContent || attempts >= maxAttempts) {
        resolve(hasVisibleContent);
      } else {
        // Trigger scroll event to help render content
        if (container && container.scrollTop !== undefined) {
          container.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        setTimeout(check, 50);
      }
    };
    
    check();
  });
}

function resetScrollState() {
  if (scrollTimeout) {
    clearTimeout(scrollTimeout);
    scrollTimeout = null;
  }
  if (scrollAbortController) {
    scrollAbortController.abort();
    scrollAbortController = null;
  }
  isScrolling = false;
}

function scrollToPosition(position, containerSelector = null) {
  // If a scroll is already in progress, wait for it to complete
  if (scrollPromise) {
    return scrollPromise.then(() => {
      return scrollToPosition(position, containerSelector);
    });
  }
  
  console.log('scrollToPosition: position=', position, 'containerSelector=', containerSelector);
  
  // Always reset state first
  resetScrollState();
  
  // Validate
  if (position === null || position === undefined || position < 0 || !isFinite(position)) {
    console.error('Invalid position:', position);
    notifyScrollComplete();
    return Promise.resolve();
  }
  
  // Set scrolling flag
  isScrolling = true;
  scrollAbortController = new AbortController();
  
  // Create promise for this scroll operation
  scrollPromise = new Promise((resolve) => {
    // Safety timeout - ensure promise always resolves
    const safetyTimeout = setTimeout(() => {
      console.warn('Scroll operation timeout - forcing completion');
      resetScrollState();
      scrollPromise = null;
      notifyScrollComplete();
      resolve();
    }, 2000);
    
    const finishScroll = () => {
      clearTimeout(safetyTimeout);
      resetScrollState();
      scrollPromise = null;
      notifyScrollComplete();
      resolve();
    };
    
    // Simple scroll function - just set scrollTop directly
    const doScroll = (container) => {
      try {
        if (!container) {
          console.error('No container provided');
          finishScroll();
          return;
        }
        
        // Use the exact position we saved
        const targetPos = position;
        console.log('Scrolling container to exact position:', targetPos);
        
        // Set scroll position directly
        if (container.scrollTop !== undefined) {
          container.scrollTop = targetPos;
          // Trigger scroll event immediately
          container.dispatchEvent(new Event('scroll', { bubbles: true }));
          
          // Wait longer for content to render, then verify
          scrollTimeout = setTimeout(() => {
            try {
              const current = container.scrollTop;
              const diff = Math.abs(current - targetPos);
              console.log('Position check: current=', current, 'target=', targetPos, 'diff=', diff);
              
              // If off, adjust once
              if (diff > 1) {
                console.log('Adjusting to exact position');
                container.scrollTop = targetPos;
                container.dispatchEvent(new Event('scroll', { bubbles: true }));
              }
              
              // Wait a bit more for content to render, then trigger final events
              setTimeout(() => {
                container.dispatchEvent(new Event('scroll', { bubbles: true }));
                finishScroll();
              }, 300);
            } catch (e) {
              console.error('Error in verification:', e);
              finishScroll();
            }
          }, 400);
        } else {
          // Window scroll
          document.documentElement.scrollTop = targetPos;
          document.body.scrollTop = targetPos;
          window.scrollTo({ top: targetPos, behavior: 'auto' });
          
          scrollTimeout = setTimeout(() => {
            const current = window.pageYOffset || window.scrollY || document.documentElement.scrollTop || 0;
            if (Math.abs(current - targetPos) > 1) {
              document.documentElement.scrollTop = targetPos;
              document.body.scrollTop = targetPos;
              window.scrollTo({ top: targetPos, behavior: 'auto' });
            }
            
            // Wait a bit more for content to render
            setTimeout(() => {
              finishScroll();
            }, 300);
          }, 400);
        }
      } catch (error) {
        console.error('Error in doScroll:', error);
        finishScroll();
      }
    };
  
    // Step 1: Try container selector if provided (this is the container we saved the pin from)
    if (containerSelector && containerSelector !== 'window') {
      try {
        const containers = document.querySelectorAll(containerSelector);
        console.log('Found', containers.length, 'containers with selector:', containerSelector);
        
        if (containers.length > 0) {
          // If multiple containers, find the one that's actually scrollable and matches our position
          let bestContainer = null;
          
          if (containers.length === 1) {
            bestContainer = containers[0];
          } else {
            // Find the container that's actually scrollable and has scrollTop close to our target
            // or has the highest scrollTop (most likely to be the scroll container)
            let bestMatch = null;
            let bestScrollTop = -1;
            
            for (const container of containers) {
              if (container && container.scrollTop !== undefined) {
                const maxScroll = container.scrollHeight - container.clientHeight;
                const currentScroll = container.scrollTop || 0;
                
                // Prefer containers that are scrollable and have scrollTop close to our position
                if (maxScroll > 0) {
                  // If current scroll is close to target, it's likely the right one
                  const diff = Math.abs(currentScroll - position);
                  if (diff < 100 || currentScroll > bestScrollTop) {
                    bestScrollTop = currentScroll;
                    bestMatch = container;
                  }
                }
              }
            }
            
            bestContainer = bestMatch || containers[0];
          }
          
          if (bestContainer && bestContainer.scrollTop !== undefined) {
            const maxScroll = bestContainer.scrollHeight - bestContainer.clientHeight;
            if (maxScroll > 0) {
              console.log('Using saved container selector, scrolling to:', position, 'container scrollTop:', bestContainer.scrollTop, 'maxScroll:', maxScroll);
              doScroll(bestContainer);
              return;
            }
          }
        }
      } catch (e) {
        console.error('Error with container selector:', e);
      }
    }
    
    // Step 2: Try to find the scrollable element (should match what we saved)
    try {
      const scrollableEl = findScrollableElement();
      if (scrollableEl && scrollableEl.scrollTop !== undefined) {
        console.log('Using detected scrollable element, scrolling to:', position);
        doScroll(scrollableEl);
        return;
      }
    } catch (e) {
      console.error('Error finding scrollable element:', e);
    }
    
    // Step 3: Fallback to window scroll
    console.log('Using window scroll fallback, scrolling to:', position);
    try {
      // For window scroll, use the window scroll logic directly
      document.documentElement.scrollTop = position;
      document.body.scrollTop = position;
      window.scrollTo({ top: position, behavior: 'auto' });
      
      scrollTimeout = setTimeout(() => {
        const current = window.pageYOffset || window.scrollY || document.documentElement.scrollTop || 0;
        if (Math.abs(current - position) > 1) {
          document.documentElement.scrollTop = position;
          document.body.scrollTop = position;
          window.scrollTo({ top: position, behavior: 'auto' });
        }
        
        // Wait a bit more for content to render
        setTimeout(() => {
          finishScroll();
        }, 300);
      }, 400);
    } catch (e) {
      console.error('Error in window scroll:', e);
      finishScroll();
    }
  });
  
  return scrollPromise;
}

function scrollToChatGPTElement(dataStart, viewportOffset = 0) {
  // Find element with matching data-start
  let targetElement = document.querySelector(`[data-start="${dataStart}"]`);
  
  // If not found, find closest
  if (!targetElement) {
    const allElements = document.querySelectorAll('[data-start]');
    let closest = null;
    let closestDiff = Infinity;
    
    for (const el of allElements) {
      const elStart = parseInt(el.getAttribute('data-start'), 10);
      if (!isNaN(elStart)) {
        const diff = Math.abs(elStart - dataStart);
        if (diff < closestDiff) {
          closestDiff = diff;
          closest = el;
        }
      }
    }
    targetElement = closest;
  }
  
  if (!targetElement) {
    return false;
  }
  
  // Find scroll container
  const scrollableEl = findScrollableElement();
  const scrollContainer = scrollableEl && scrollableEl !== document.documentElement && scrollableEl !== document.body 
    ? scrollableEl 
    : null;
  
  if (scrollContainer) {
    // Calculate position relative to container
    const rect = targetElement.getBoundingClientRect();
    const containerRect = scrollContainer.getBoundingClientRect();
    const targetScroll = rect.top - containerRect.top + scrollContainer.scrollTop + (viewportOffset || 0);
    
    scrollContainer.scrollTop = Math.max(0, targetScroll);
    scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));
    
    // Trigger multiple scroll events to ensure content renders
    setTimeout(() => {
      scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));
      scrollContainer.dispatchEvent(new Event('scrollend', { bubbles: true }));
    }, 50);
    
    setTimeout(() => {
      scrollContainer.dispatchEvent(new Event('scroll', { bubbles: true }));
    }, 150);
  } else {
    // Use scrollIntoView for window
    targetElement.scrollIntoView({ behavior: 'auto', block: 'start' });
    if (viewportOffset !== 0) {
      setTimeout(() => window.scrollBy({ top: viewportOffset, behavior: 'auto' }), 50);
    }
  }
  
  return true;
}

function scrollToElementBySelector(selector, viewportOffset = 0) {
  // Don't use scrollIntoView - it doesn't work well with custom scroll containers
  // Instead, we'll use pixel-based scrolling on the container
  return false; // Force fallback to pixel scrolling
}

function notifyScrollComplete() {
  // Notify side panel that scrolling is complete
  chrome.runtime.sendMessage({
    action: 'scrollComplete'
  }).catch(() => {
    // Side panel might not be listening, that's okay
  });
}

async function scrollToPin(pinId) {
  // Wait for any ongoing scroll to complete first
  if (scrollPromise) {
    await scrollPromise;
  }
  
  // Always reset state first to prevent stuck states
  resetScrollState();
  
  const pin = pins.find(p => p.id === pinId);
  if (!pin) {
    console.error('Pin not found:', pinId);
    return;
  }
  
  console.log('Scrolling to pin:', pin.scrollY);
  
  // Try ChatGPT method first
  if (pin.chatgptDataStart !== undefined) {
    isScrolling = true;
    scrollAbortController = new AbortController();
    
    if (scrollToChatGPTElement(pin.chatgptDataStart, pin.viewportOffset || 0)) {
      // Wait for content to render
      await new Promise(resolve => setTimeout(resolve, 500));
      showPinIndicator(pin.scrollY);
      resetScrollState();
      notifyScrollComplete();
      return;
    }
    resetScrollState();
  }
  
  // Use pixel scroll
  await scrollToPosition(pin.scrollY, pin.scrollContainerSelector);
  
  // Wait a bit more before showing indicator
  await new Promise(resolve => setTimeout(resolve, 200));
  showPinIndicator(pin.scrollY);
}

function scrollToChatGPTBottom() {
  // Find element with highest data-end value (this should be the actual last element)
  const allElements = document.querySelectorAll('[data-end]');
  let maxDataEnd = -1;
  let lastElement = null;
  
  for (const el of allElements) {
    const dataEnd = parseInt(el.getAttribute('data-end'), 10);
    if (!isNaN(dataEnd) && dataEnd > maxDataEnd) {
      maxDataEnd = dataEnd;
      lastElement = el;
    }
  }
  
  if (lastElement) {
    const dataStart = lastElement.getAttribute('data-start');
    console.log('Scrolling to element with highest data-end:', maxDataEnd, 'data-start:', dataStart);
    lastElement.scrollIntoView({ behavior: 'smooth', block: 'end' });
    return true;
  }
  
  return false;
}

async function scrollToBottom() {
  // Wait for any ongoing scroll to complete first
  if (scrollPromise) {
    await scrollPromise;
  }
  
  // First try ChatGPT-specific method
  if (scrollToChatGPTBottom()) {
    return;
  }
  
  // Get the maximum scroll position from multiple sources
  const maxScroll = Math.max(
    document.body.scrollHeight,
    document.documentElement.scrollHeight,
    document.body.offsetHeight,
    document.documentElement.offsetHeight,
    document.body.clientHeight,
    document.documentElement.clientHeight
  );
  
  // Also check scrollable element
  const scrollableEl = findScrollableElement();
  let scrollableMax = maxScroll;
  if (scrollableEl && scrollableEl !== document.documentElement) {
    scrollableMax = Math.max(maxScroll, scrollableEl.scrollHeight - scrollableEl.clientHeight);
  }
  
  console.log('Scrolling to bottom. Max scroll:', scrollableMax, 'px');
  
  await scrollToPosition(scrollableMax);
}

async function deletePin(pinId) {
  pins = pins.filter(p => p.id !== pinId);
  await savePins();
  updateSidePanel();
}

async function renamePin(pinId, newName) {
  const pin = pins.find(p => p.id === pinId);
  if (pin) {
    if (newName === '') {
      // Clear the name so it uses default "Pin X"
      delete pin.name;
    } else {
      pin.name = newName;
    }
    await savePins();
    updateSidePanel();
    console.log('Pin renamed:', pinId, 'to:', newName || '(default)');
  }
}

function savePins() {
  // If a save is already in progress, return that promise
  if (savePinsPromise) {
    return savePinsPromise;
  }
  
  // Check if chrome.storage is available
  if (!chrome || !chrome.storage || !chrome.storage.local) {
    console.warn('chrome.storage is not available, cannot save pins');
    return Promise.resolve();
  }
  
  try {
    // Double-check before calling
    if (typeof chrome.storage.local.get !== 'function' || typeof chrome.storage.local.set !== 'function') {
      console.warn('chrome.storage.local methods are not available');
      return Promise.resolve();
    }
    
    const pageKey = getPageKey();
    currentPageKey = pageKey;
    console.log('Saving pins for page key:', pageKey);
    savePinsPromise = new Promise((resolve, reject) => {
      chrome.storage.local.get(['pins'], (result) => {
        try {
          if (chrome.runtime.lastError) {
            console.error('Error loading pins for save:', chrome.runtime.lastError);
            savePinsPromise = null;
            reject(chrome.runtime.lastError);
            return;
          }
          
          const allPins = result?.pins || {};
          allPins[pageKey] = pins;
          
          if (typeof chrome.storage.local.set === 'function') {
            chrome.storage.local.set({ pins: allPins }, () => {
              savePinsPromise = null;
              if (chrome.runtime.lastError) {
                console.error('Error saving pins:', chrome.runtime.lastError);
                reject(chrome.runtime.lastError);
              } else {
                resolve();
              }
            });
          } else {
            savePinsPromise = null;
            resolve();
          }
        } catch (error) {
          savePinsPromise = null;
          console.error('Error in savePins callback:', error);
          reject(error);
        }
      });
    });
    
    return savePinsPromise;
  } catch (error) {
    console.error('Error saving pins:', error);
    savePinsPromise = null;
    return Promise.reject(error);
  }
}

function updateSidePanel() {
  // Notify side panel to update
  try {
    if (chrome && chrome.runtime && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({
        action: 'pinsUpdated',
        pins: pins
      }).catch(() => {
        // Side panel might not be listening, that's okay
      });
    }
  } catch (error) {
    console.error('Error updating side panel:', error);
  }
}

function showPinIndicator(scrollY) {
  // Create a visual indicator at the pin position
  const indicator = document.createElement('div');
  indicator.className = 'pin-indicator';
  indicator.style.cssText = `
    position: absolute;
    left: 0;
    top: ${scrollY}px;
    width: 4px;
    height: 100px;
    background: linear-gradient(to bottom, #4CAF50, #45a049);
    z-index: 10000;
    pointer-events: none;
    animation: pinPulse 1s ease-out;
  `;
  
  document.body.appendChild(indicator);
  
  setTimeout(() => {
    indicator.style.opacity = '0';
    indicator.style.transition = 'opacity 0.5s';
    setTimeout(() => indicator.remove(), 500);
  }, 1000);
}

// Add CSS animation for pin indicator
const style = document.createElement('style');
style.textContent = `
  @keyframes pinPulse {
    0% {
      opacity: 0;
      transform: scaleX(0);
    }
    50% {
      opacity: 1;
      transform: scaleX(1);
    }
    100% {
      opacity: 0.7;
      transform: scaleX(1);
    }
  }
`;
document.head.appendChild(style);

