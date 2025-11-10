# Pin It - Chrome Extension

A Chrome extension that allows you to pin scroll positions on long pages (like ChatGPT conversations) and quickly navigate to them via a side panel.

## Features

- 📌 **Pin Scroll Positions**: Click "Add Pin" to save your current scroll position
- 📋 **Side Panel**: View all your pins in an easy-to-access side panel
- 🎯 **Quick Navigation**: Click any pin to smoothly scroll to that position
- ⬇️ **Scroll to Bottom**: One-click button to return to the bottom of the page
- 🗑️ **Delete Pins**: Remove pins you no longer need
- 💾 **Per-Page Storage**: Pins are saved per URL, so each page has its own set of pins

## Installation

1. Open Chrome and navigate to `chrome://extensions/`
2. Enable "Developer mode" (toggle in the top right)
3. Click "Load unpacked"
4. Select the `pin-it` folder
5. The extension icon should appear in your toolbar

## Usage

1. Navigate to any long scrollable page (like a ChatGPT conversation)
2. Scroll to a position you want to pin
3. Click the extension icon to open the side panel
4. Click "Add Pin" to save your current scroll position
5. Click any pin in the list to scroll to that position
6. Use "Scroll to Bottom" to quickly return to the end of the page
7. Click "Delete" on any pin to remove it

## How It Works

- **Content Script**: Injected into every page to handle pinning and scrolling
- **Side Panel**: Provides the UI for managing pins
- **Storage**: Pins are saved per URL using Chrome's storage API
- **Visual Feedback**: A green indicator briefly appears when you add a pin

## Files Structure

```
pin-it/
├── manifest.json       # Extension configuration
├── background.js       # Service worker for extension logic
├── content.js          # Script injected into web pages
├── content.css         # Styles for pin indicators
├── sidepanel.html      # Side panel HTML
├── sidepanel.css       # Side panel styles
├── sidepanel.js        # Side panel functionality
├── icons/              # Extension icons
└── README.md           # This file
```

## Notes

- Pins are stored per URL, so each page maintains its own set of pins
- The extension works on all websites
- Pins persist until you delete them or clear browser storage

## Development

To modify the extension:
1. Make your changes to the files
2. Go to `chrome://extensions/`
3. Click the refresh icon on the extension card
4. Test your changes

## License

MIT

