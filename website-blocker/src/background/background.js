// Storage functions
async function getBlockedSites() {
  const result = await chrome.storage.local.get(['blockedSites']);
  return result.blockedSites || [];
}

async function saveBlockedSites(sites) {
  await chrome.storage.local.set({ blockedSites: sites });
}

// Site List Storage Functions
async function getSiteLists() {
  const result = await chrome.storage.local.get(['siteLists']);
  return result.siteLists || [];
}

// Timer Storage Functions
async function getActiveTimer() {
  const result = await chrome.storage.local.get(['activeTimer']);
  return result.activeTimer || null;
}

async function startTimer(siteListId, duration) {
  const timer = {
    id: `timer-${Date.now()}`,
    siteListId: siteListId,
    startTime: Date.now(),
    duration: duration,
    isActive: true
  };
  
  await chrome.storage.local.set({ activeTimer: timer });
  
  // Create an alarm for when the timer expires
  const alarmName = 'focusTimerExpiration';
  await chrome.alarms.create(alarmName, {
    when: Date.now() + duration
  });
  console.log('Created alarm for timer expiration in', duration, 'ms at', new Date(Date.now() + duration).toISOString());
  
  // Create a periodic backup alarm that checks every minute
  await chrome.alarms.create('timerExpirationCheck', {
    delayInMinutes: 1,
    periodInMinutes: 1
  });
  console.log('Created periodic backup alarm');
  
  return timer;
}

async function stopTimer() {
  await chrome.storage.local.remove(['activeTimer']);
  
  // Clear both alarms
  await chrome.alarms.clear('focusTimerExpiration');
  await chrome.alarms.clear('timerExpirationCheck');
  console.log('Cleared timer alarms');
}

async function isTimerActive() {
  const timer = await getActiveTimer();
  if (!timer || !timer.isActive) return false;
  
  const elapsed = Date.now() - timer.startTime;
  if (elapsed >= timer.duration) {
    await stopTimer();
    return false;
  }
  
  return true;
}

async function saveSiteList(list) {
  const siteLists = await getSiteLists();
  const existingIndex = siteLists.findIndex(l => l.id === list.id);
  
  if (existingIndex >= 0) {
    siteLists[existingIndex] = list;
  } else {
    siteLists.push(list);
  }
  
  await chrome.storage.local.set({ siteLists });
  return list;
}

async function deleteSiteList(id) {
  const siteLists = await getSiteLists();
  const filteredLists = siteLists.filter(list => list.id !== id);
  await chrome.storage.local.set({ siteLists: filteredLists });
}

async function updateSiteList(id, updates) {
  const siteLists = await getSiteLists();
  const listIndex = siteLists.findIndex(l => l.id === id);
  
  if (listIndex >= 0) {
    siteLists[listIndex] = { ...siteLists[listIndex], ...updates };
    await chrome.storage.local.set({ siteLists });
    return siteLists[listIndex];
  }
  
  throw new Error('Site list not found');
}

// Schedule helper functions
function isScheduleActive(schedule) {
  if (!schedule || !schedule.enabled) return false;

  const now = new Date();
  const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const currentDay = dayNames[now.getDay()];

  if (!schedule.days || !schedule.days.includes(currentDay)) return false;

  const [startHour, startMin] = schedule.startTime.split(':').map(Number);
  const [endHour, endMin] = schedule.endTime.split(':').map(Number);

  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const startMinutes = startHour * 60 + startMin;
  const endMinutes = endHour * 60 + endMin;

  return currentMinutes >= startMinutes && currentMinutes < endMinutes;
}

async function getActiveScheduledLists() {
  const siteLists = await getSiteLists();
  return siteLists.filter(list => list.schedule && isScheduleActive(list.schedule));
}

// Helper function to generate URL filter patterns for a site
// x.com requires special handling with multiple pattern variations
function generateUrlFilters(site) {
  const patterns = [];

  // Standard patterns for all sites
  patterns.push(`*://${site}/*`);
  patterns.push(`*://www.${site}/*`);

  // Special handling for x.com - add additional pattern variations
  // x.com uses service workers that cache aggressively, so we need more patterns
  const normalizedSite = site.toLowerCase().trim().replace(/^www\./, '');
  if (normalizedSite === 'x.com') {
    patterns.push(`*://*.x.com/*`);      // Catch all subdomains
    patterns.push(`*://x.com`);           // Without trailing slash
    patterns.push(`*://www.x.com`);       // www without trailing slash
    patterns.push(`https://x.com/*`);     // Explicit HTTPS
    patterns.push(`https://www.x.com/*`); // Explicit HTTPS with www
    patterns.push(`http://x.com/*`);      // HTTP fallback
    patterns.push(`http://www.x.com/*`);  // HTTP with www
  }

  return patterns;
}

// Rules functions
// Rule ID ranges: Timer rules: 50000-99999, Individual site rules: 1000-49999, Scheduled rules: 100000-149999
async function generateRules(sites) {
  const redirectUrl = chrome.runtime.getURL('src/pages/blocked.html');
  console.log('Redirect URL:', redirectUrl);

  const rules = [];
  
  // Check for active timer
  const activeTimer = await getActiveTimer();
  const isActive = await isTimerActive();
  
  if (activeTimer && isActive) {
    // Timer is active - block sites from the active timer's list
    // Use ID range 50000-99999 for timer rules
    const siteLists = await getSiteLists();
    const activeList = siteLists.find(list => list.id === activeTimer.siteListId);

    if (activeList && activeList.sites) {
      let ruleIdCounter = 50000;

      activeList.sites.forEach(site => {
        const baseId = ruleIdCounter;
        ruleIdCounter += 500; // Large gap to accommodate allow rules

        // Create allow rules for allowed pages (higher priority)
        if (activeList.allowedPages && activeList.allowedPages.length > 0) {
          activeList.allowedPages.forEach((pattern, patternIndex) => {
            const allowFilters = generateUrlFilters(site);
            allowFilters.forEach((filter, filterIndex) => {
              rules.push({
                id: baseId + 100 + (patternIndex * 10) + filterIndex,
                priority: 2,
                action: { type: "allow" },
                condition: {
                  urlFilter: filter.replace('/*', pattern + '*'),
                  resourceTypes: ["main_frame"]
                }
              });
            });
          });
        }

        // For timer lists, show audio mode only for YouTube, block others normally
        const isYouTube = site.includes('youtube.com');

        if (!activeList.audioMode || !isYouTube) {
          // Regular blocking rules for non-YouTube sites or non-audio mode
          const urlFilters = generateUrlFilters(site);

          urlFilters.forEach((filter, index) => {
            rules.push({
              id: baseId + index,
              priority: 1,
              action: {
                type: "redirect",
                redirect: { url: redirectUrl }
              },
              condition: {
                urlFilter: filter,
                resourceTypes: ["main_frame"]
              }
            });
          });
        }
      });
    }
  }

  // Check for active scheduled lists (always check, even when timer is active)
  // Use ID range 100000-149999 for scheduled rules
  const scheduledLists = await getActiveScheduledLists();
  if (scheduledLists.length > 0) {
    let ruleIdCounter = 100000;

    scheduledLists.forEach(list => {
      // Skip if this list is already being blocked by timer
      if (activeTimer && isActive && list.id === activeTimer.siteListId) {
        return;
      }

      list.sites.forEach(site => {
        const baseId = ruleIdCounter;
        ruleIdCounter += 500;

        // Create allow rules for allowed pages (higher priority)
        if (list.allowedPages && list.allowedPages.length > 0) {
          list.allowedPages.forEach((pattern, patternIndex) => {
            const allowFilters = generateUrlFilters(site);
            allowFilters.forEach((filter, filterIndex) => {
              rules.push({
                id: baseId + 100 + (patternIndex * 10) + filterIndex,
                priority: 2,
                action: { type: "allow" },
                condition: {
                  urlFilter: filter.replace('/*', pattern + '*'),
                  resourceTypes: ["main_frame"]
                }
              });
            });
          });
        }

        const isYouTube = site.includes('youtube.com');

        if (!list.audioMode || !isYouTube) {
          const urlFilters = generateUrlFilters(site);

          urlFilters.forEach((filter, index) => {
            rules.push({
              id: baseId + index,
              priority: 1,
              action: {
                type: "redirect",
                redirect: { url: redirectUrl }
              },
              condition: {
                urlFilter: filter,
                resourceTypes: ["main_frame"]
              }
            });
          });
        }
      });
    });
  }

  if (!(activeTimer && isActive)) {
    // No active timer - use individual site blocking
    // Use ID range 1000-49999 for individual site rules
    let ruleIdCounter = 1000;
    
    sites.forEach((site) => {
      const baseId = ruleIdCounter;
      ruleIdCounter += 500; // Large gap to accommodate allow rules
      const domain = site.url;

      // Create allow rules for whitelisted patterns (higher priority)
      if (site.whitelist && site.whitelist.length > 0) {
        site.whitelist.forEach((pattern, patternIndex) => {
          const allowFilters = generateUrlFilters(domain);
          allowFilters.forEach((filter, filterIndex) => {
            rules.push({
              id: baseId + 100 + (patternIndex * 10) + filterIndex,
              priority: 2,
              action: { type: "allow" },
              condition: {
                urlFilter: filter.replace('/*', pattern + '*'),
                resourceTypes: ["main_frame"]
              }
            });
          });
        });
      }

      // For individual sites, show audio mode only for YouTube, block others normally
      const isYouTube = domain.includes('youtube.com');

      if (!site.audioMode || !isYouTube) {
        // Regular blocking rules for non-YouTube sites or non-audio mode sites
        const urlFilters = generateUrlFilters(domain);

        urlFilters.forEach((filter, index) => {
          rules.push({
            id: baseId + index,
            priority: 1,
            action: {
              type: "redirect",
              redirect: { url: redirectUrl }
            },
            condition: {
              urlFilter: filter,
              resourceTypes: ["main_frame"]
            }
          });
        });
      }
    });
  }
  
  return rules;
}

// Mutex for rule updates to prevent race conditions
let ruleUpdateQueue = Promise.resolve();
let isUpdatingRules = false;

async function updateRules(newRules) {
  // Queue the update to prevent concurrent modifications
  ruleUpdateQueue = ruleUpdateQueue.then(async () => {
    if (isUpdatingRules) {
      console.log('Rule update already in progress, waiting...');
      // Wait a bit and retry
      await new Promise(resolve => setTimeout(resolve, 100));
      return updateRules(newRules);
    }
    
    try {
      isUpdatingRules = true;
      console.log('Updating rules:', newRules.length, 'rules');
      
      const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
      const existingIds = existingRules.map(rule => rule.id);
      console.log('Removing existing rule IDs:', existingIds.length, 'rules');
      
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: existingIds,
        addRules: newRules
      });
      
      console.log('Rules updated successfully');
    } catch (error) {
      console.error('Error updating rules:', error);
      throw error;
    } finally {
      isUpdatingRules = false;
    }
  }).catch(error => {
    console.error('Error in rule update queue:', error);
    isUpdatingRules = false;
    // Re-throw so callers know the update failed
    throw error;
  });

  return ruleUpdateQueue;
}

console.log('Background script loaded');

// Track last known schedule state to detect transitions
let lastScheduleState = null;

// Force-remove any orphaned scheduled rules (IDs 100000-149999) from DNR
async function forceRemoveScheduledRules() {
  const currentRules = await chrome.declarativeNetRequest.getDynamicRules();
  const scheduledRuleIds = currentRules
    .filter(r => r.id >= 100000 && r.id < 150000)
    .map(r => r.id);
  if (scheduledRuleIds.length > 0) {
    console.log('Force-removing orphaned scheduled rules:', scheduledRuleIds.length);
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: scheduledRuleIds,
      addRules: []
    });
  }
}

// Check if schedule state has changed and update rules if needed
async function checkScheduleTransitions() {
  try {
    const scheduledLists = await getActiveScheduledLists();
    const currentState = scheduledLists.map(l => l.id).sort().join(',');

    let schedulesActivated = false;

    if (lastScheduleState === null) {
      // Service worker just woke up — ALWAYS regenerate rules to sync
      // DNR state with current schedule status. This fixes stale scheduled
      // rules persisting after the schedule window has ended.
      console.log('Service worker restarted, regenerating rules (active schedules:', currentState || 'none', ')');
      const sites = await getBlockedSites();
      const rules = await generateRules(sites);
      await updateRules(rules);

      // Safety net: if no schedules are active, force-remove any orphaned scheduled rules
      if (currentState === '') {
        await forceRemoveScheduledRules();
      }

      console.log('Rules synced after service worker restart');
    } else if (lastScheduleState !== currentState) {
      console.log('Schedule state changed:', lastScheduleState, '->', currentState);
      const sites = await getBlockedSites();
      const rules = await generateRules(sites);
      await updateRules(rules);

      // Detect activation: previous state had no active schedules, now it does
      if (lastScheduleState === '' && currentState !== '') {
        schedulesActivated = true;
      }

      // Safety net when schedules deactivate
      if (currentState === '') {
        await forceRemoveScheduledRules();
      }

      console.log('Rules updated for schedule transition');
    }

    lastScheduleState = currentState;
    return { hasActiveSchedules: currentState !== '', schedulesActivated };
  } catch (error) {
    console.error('Error checking schedule transitions:', error);
    return { hasActiveSchedules: false, schedulesActivated: false };
  }
}

// Set up the schedule check alarm
async function setupScheduleAlarm() {
  await chrome.alarms.create('scheduleCheck', {
    delayInMinutes: 1,
    periodInMinutes: 1
  });
  console.log('Created schedule check alarm');
}

// Enforce blocking on already-open tabs when a block activates
// DNR only intercepts new requests, so tabs loaded before the block need explicit handling
async function enforceBlockingOnOpenTabs() {
  try {
    const redirectUrl = chrome.runtime.getURL('src/pages/blocked.html');
    const blockedHostnames = new Set();
    const audioModeHostnames = new Set();

    // 1. Check active timer
    const activeTimer = await getActiveTimer();
    const timerIsActive = await isTimerActive();

    if (activeTimer && timerIsActive) {
      const siteLists = await getSiteLists();
      const activeList = siteLists.find(list => list.id === activeTimer.siteListId);
      if (activeList && activeList.sites) {
        for (const site of activeList.sites) {
          const normalized = site.replace('www.', '').toLowerCase();
          if (activeList.audioMode && normalized.includes('youtube.com')) {
            audioModeHostnames.add(normalized);
          } else {
            blockedHostnames.add(normalized);
          }
        }
      }
    }

    // 2. Check active scheduled lists
    const scheduledLists = await getActiveScheduledLists();
    for (const list of scheduledLists) {
      if (activeTimer && timerIsActive && list.id === activeTimer.siteListId) continue;
      for (const site of list.sites) {
        const normalized = site.replace('www.', '').toLowerCase();
        if (list.audioMode && normalized.includes('youtube.com')) {
          audioModeHostnames.add(normalized);
        } else {
          blockedHostnames.add(normalized);
        }
      }
    }

    // 3. Check individual blocked sites (only when no timer is active)
    if (!(activeTimer && timerIsActive)) {
      const sites = await getBlockedSites();
      for (const site of sites) {
        const normalized = site.url.replace('www.', '').toLowerCase();
        if (site.audioMode && normalized.includes('youtube.com')) {
          audioModeHostnames.add(normalized);
        } else {
          blockedHostnames.add(normalized);
        }
      }
    }

    if (blockedHostnames.size === 0 && audioModeHostnames.size === 0) return;

    // Redirect tabs matching blocked hostnames
    if (blockedHostnames.size > 0) {
      const urlPatterns = [];
      for (const hostname of blockedHostnames) {
        urlPatterns.push(`*://${hostname}/*`);
        urlPatterns.push(`*://www.${hostname}/*`);
      }

      const matchingTabs = await chrome.tabs.query({ url: urlPatterns });
      console.log('Enforcing block on', matchingTabs.length, 'open tab(s)');

      for (const tab of matchingTabs) {
        if (tab.url && tab.url.includes(chrome.runtime.id)) continue;
        try {
          await chrome.tabs.update(tab.id, { url: redirectUrl });
          console.log('Redirected tab', tab.id, ':', tab.url);
        } catch (err) {
          console.error('Failed to redirect tab', tab.id, ':', err);
        }
      }
    }

    // Reload audio-mode YouTube tabs so content script re-runs with overlay
    if (audioModeHostnames.size > 0) {
      const audioPatterns = [];
      for (const hostname of audioModeHostnames) {
        audioPatterns.push(`*://${hostname}/*`);
        audioPatterns.push(`*://www.${hostname}/*`);
      }

      const audioTabs = await chrome.tabs.query({ url: audioPatterns });
      for (const tab of audioTabs) {
        if (tab.url && tab.url.includes(chrome.runtime.id)) continue;
        try {
          await chrome.tabs.reload(tab.id);
          console.log('Reloaded audio mode tab', tab.id, ':', tab.url);
        } catch (err) {
          console.error('Failed to reload audio tab', tab.id, ':', err);
        }
      }
    }
  } catch (error) {
    console.error('Error enforcing blocking on open tabs:', error);
  }
}

// Check for expired timers - called on startup and periodically
async function checkAndCleanExpiredTimer() {
  try {
    const timer = await getActiveTimer();
    if (timer) {
      const elapsed = Date.now() - timer.startTime;
      console.log(`Checking timer: elapsed ${elapsed}ms, duration ${timer.duration}ms`);

      if (elapsed >= timer.duration) {
        console.log('Found expired timer, cleaning up...');

        // Clear both alarms first
        await chrome.alarms.clear('focusTimerExpiration');
        await chrome.alarms.clear('timerExpirationCheck');

        // Remove timer from storage
        await chrome.storage.local.remove(['activeTimer']);

        // CRITICAL: Force-remove all timer rules FIRST before regenerating
        // This ensures timer rules are cleared even if regeneration has issues
        const currentRulesBefore = await chrome.declarativeNetRequest.getDynamicRules();
        const timerRuleIds = currentRulesBefore.filter(r => r.id >= 50000 && r.id < 100000).map(r => r.id);

        if (timerRuleIds.length > 0) {
          console.log('Force-removing timer rules first:', timerRuleIds.length, 'rules');
          await chrome.declarativeNetRequest.updateDynamicRules({
            removeRuleIds: timerRuleIds,
            addRules: []
          });
          console.log('Timer rules force-removed');
        }

        // Now regenerate rules (should only include individual blocked sites and schedules)
        try {
          const sites = await getBlockedSites();
          const rules = await generateRules(sites);
          console.log('Generated', rules.length, 'rules after timer expiration');

          // Log rule ID ranges for debugging
          const ruleRanges = {
            individual: rules.filter(r => r.id >= 1000 && r.id < 50000).length,
            timer: rules.filter(r => r.id >= 50000 && r.id < 100000).length,
            scheduled: rules.filter(r => r.id >= 100000).length
          };
          console.log('Rule ranges:', ruleRanges);

          if (ruleRanges.timer > 0) {
            console.error('BUG: Timer rules generated after timer expiration!');
          }

          await updateRules(rules);
          console.log('Rules updated successfully after timer expiration');

          // Final verification
          const currentRulesAfter = await chrome.declarativeNetRequest.getDynamicRules();
          const timerRulesRemaining = currentRulesAfter.filter(r => r.id >= 50000 && r.id < 100000);

          if (timerRulesRemaining.length > 0) {
            console.error('Timer rules STILL exist after cleanup:', timerRulesRemaining.length);
            // Emergency force-remove
            await chrome.declarativeNetRequest.updateDynamicRules({
              removeRuleIds: timerRulesRemaining.map(r => r.id),
              addRules: []
            });
            console.log('Emergency force-removed remaining timer rules');
          } else {
            console.log('Verified: No timer rules remaining');
          }
        } catch (ruleError) {
          console.error('Error updating rules after timer expiration:', ruleError);
        }

        // Update icon
        await updateExtensionIcon(false);

        console.log('Expired timer cleaned up successfully');
        return true;
      }
    }
    return false;
  } catch (error) {
    console.error('Error checking for expired timer:', error);
    return false;
  }
}

chrome.runtime.onInstalled.addListener(async (details) => {
  try {
    console.log('Extension installed/reloaded, reason:', details.reason);

    // Run migration on install or update
    if (details.reason === 'install' || details.reason === 'update') {
      await runMigrations();
    }

    // Check for expired timers
    await checkAndCleanExpiredTimer();

    // Set up schedule check alarm
    await setupScheduleAlarm();

    // Initialize schedule state
    await checkScheduleTransitions();

    const sites = await getBlockedSites();
    console.log('Sites on install:', sites);
    const rules = await generateRules(sites);
    console.log('Rules generated on install:', rules);
    await updateRules(rules);
    console.log('Rules applied on install');

    // Set correct icon based on timer state
    const activeTimer = await getActiveTimer();
    const isActive = await isTimerActive();
    await updateExtensionIcon(activeTimer && isActive);
  } catch (error) {
    console.error('Error applying rules on install:', error);
  }
});

// Check for expired timers when service worker starts up
chrome.runtime.onStartup.addListener(async () => {
  try {
    console.log('Service worker started up');
    await checkAndCleanExpiredTimer();

    // Set up schedule check alarm
    await setupScheduleAlarm();

    // Initialize schedule state and update rules if schedules are active
    await checkScheduleTransitions();

    // Regenerate rules to catch any active schedules
    const sites = await getBlockedSites();
    const rules = await generateRules(sites);
    await updateRules(rules);
  } catch (error) {
    console.error('Error on startup:', error);
  }
});

// Migration function to handle data structure changes
async function runMigrations() {
  console.log('Running migrations...');
  
  try {
    // Check migration version
    const result = await chrome.storage.local.get(['migrationVersion']);
    const currentVersion = result.migrationVersion || 0;
    
    // Migration 1: Add whitelist property to sites
    if (currentVersion < 1) {
      console.log('Running migration 1: Adding whitelist property');
      const sites = await getBlockedSites();
      let needsSave = false;
      
      sites.forEach(site => {
        if (!site.whitelist) {
          site.whitelist = [];
          needsSave = true;
        }
      });
      
      if (needsSave) {
        await saveBlockedSites(sites);
        console.log('Migration 1 complete');
      }
    }
    
    // Update migration version
    await chrome.storage.local.set({ migrationVersion: 1 });
    console.log('All migrations complete');
  } catch (error) {
    console.error('Error running migrations:', error);
  }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  console.log('Received message:', request.action);
  
  switch (request.action) {
    case 'GET_BLOCKED_SITES':
      handleGetBlockedSites(sendResponse);
      return true;
    case 'ADD_SITE':
      handleAddSite(request.payload, sendResponse);
      return true;
    case 'DELETE_SITE':
      handleDeleteSite(request.payload.website, sendResponse);
      return true;
    case 'CHECK_AUDIO_MODE':
      handleCheckAudioMode(request.payload.url, sendResponse);
      return true;
    case 'ADD_WHITELIST':
      handleAddWhitelist(request.payload)
        .then(result => sendResponse(result))
        .catch(error => {
          console.error('Error in ADD_WHITELIST:', error);
          sendResponse({ success: false, error: error.message });
        });
      return true;
    case 'REMOVE_WHITELIST':
      handleRemoveWhitelist(request.payload, sendResponse).catch(error => {
        console.error('Error in REMOVE_WHITELIST:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'GET_WHITELIST':
      handleGetWhitelist(request.payload.site, sendResponse).catch(error => {
        console.error('Error in GET_WHITELIST:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'CHECK_WHITELIST':
      handleCheckWhitelist(request.payload, sendResponse).catch(error => {
        console.error('Error in CHECK_WHITELIST:', error);
        sendResponse({ isWhitelisted: false, isBlocked: true });
      });
      return true;
    case 'TEST_MESSAGE':
      console.log('Test message received');
      sendResponse({ success: true, message: 'Test successful' });
      return true;
    case 'GET_SITE_LISTS':
      handleGetSiteLists(sendResponse).catch(error => {
        console.error('Error in GET_SITE_LISTS:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'CREATE_SITE_LIST':
      handleCreateSiteList(request.payload, sendResponse).catch(error => {
        console.error('Error in CREATE_SITE_LIST:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'DELETE_SITE_LIST':
      handleDeleteSiteList(request.payload.id, sendResponse).catch(error => {
        console.error('Error in DELETE_SITE_LIST:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'UPDATE_SITE_LIST':
      handleUpdateSiteList(request.payload, sendResponse).catch(error => {
        console.error('Error in UPDATE_SITE_LIST:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'ADD_SITE_TO_LIST':
      handleAddSiteToList(request.payload, sendResponse).catch(error => {
        console.error('Error in ADD_SITE_TO_LIST:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'REMOVE_SITE_FROM_LIST':
      handleRemoveSiteFromList(request.payload, sendResponse).catch(error => {
        console.error('Error in REMOVE_SITE_FROM_LIST:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'ADD_ALLOWED_PAGE':
      handleAddAllowedPage(request.payload, sendResponse).catch(error => {
        console.error('Error in ADD_ALLOWED_PAGE:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'REMOVE_ALLOWED_PAGE':
      handleRemoveAllowedPage(request.payload, sendResponse).catch(error => {
        console.error('Error in REMOVE_ALLOWED_PAGE:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'GET_ACTIVE_TIMER':
      handleGetActiveTimer(sendResponse).catch(error => {
        console.error('Error in GET_ACTIVE_TIMER:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'START_TIMER':
      handleStartTimer(request.payload, sendResponse).catch(error => {
        console.error('Error in START_TIMER:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'STOP_TIMER':
      handleStopTimer(sendResponse).catch(error => {
        console.error('Error in STOP_TIMER:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'DISABLE_AUDIO_MODE_TEMPORARILY':
      handleDisableAudioModeTemporarily(request.payload, sendResponse).catch(error => {
        console.error('Error in DISABLE_AUDIO_MODE_TEMPORARILY:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'CHECK_TEMPORARY_WHITELIST':
      handleCheckTemporaryWhitelist(request.payload, sendResponse).catch(error => {
        console.error('Error in CHECK_TEMPORARY_WHITELIST:', error);
        sendResponse({ isTemporarilyDisabled: false });
      });
      return true;
    case 'GET_ACTIVE_SCHEDULED_LISTS':
      handleGetActiveScheduledLists(sendResponse).catch(error => {
        console.error('Error in GET_ACTIVE_SCHEDULED_LISTS:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'CHECK_SHOULD_BLOCK':
      handleCheckShouldBlock(request.payload, sendResponse).catch(error => {
        console.error('Error in CHECK_SHOULD_BLOCK:', error);
        sendResponse({ shouldBlock: false });
      });
      return true;
    case 'DEBUG_GET_RULES':
      handleDebugGetRules(sendResponse).catch(error => {
        console.error('Error in DEBUG_GET_RULES:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    case 'FORCE_CLEAR_TIMER_RULES':
      handleForceClearTimerRules(sendResponse).catch(error => {
        console.error('Error in FORCE_CLEAR_TIMER_RULES:', error);
        sendResponse({ success: false, error: error.message });
      });
      return true;
    default:
      console.log('Unknown action:', request.action);
      return false;
  }
});

async function handleGetBlockedSites(sendResponse) {
  try {
    const sites = await getBlockedSites();
    sendResponse({ success: true, data: sites });
  } catch (error) {
    console.error('Error in handleGetBlockedSites:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleAddSite(request, sendResponse) {
  try {
    const { website, audioMode } = request;
    console.log('Adding site:', website, 'Audio mode:', audioMode);
    const sites = await getBlockedSites();
    
    if (sites.some(site => site.url === website)) {
      sendResponse({ success: false, error: 'Site already blocked' });
      return;
    }
    
    const newSite = { url: website, audioMode: audioMode || false, whitelist: [] };
    sites.push(newSite);
    await saveBlockedSites(sites);
    console.log('Saved sites:', sites);
    
    const rules = await generateRules(sites);
    console.log('Generated rules for sites:', rules);
    await updateRules(rules);
    
    // Verify rules were applied
    const appliedRules = await chrome.declarativeNetRequest.getDynamicRules();
    console.log('Currently active rules:', appliedRules);
    
    sendResponse({ success: true });
  } catch (error) {
    console.error('Error adding site:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleDeleteSite(website, sendResponse) {
  try {
    const sites = await getBlockedSites();
    const filteredSites = sites.filter(site => site.url !== website);
    await saveBlockedSites(filteredSites);
    
    const rules = await generateRules(filteredSites);
    await updateRules(rules);
    
    sendResponse({ success: true });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

async function handleCheckAudioMode(hostname, sendResponse) {
  try {
    console.log('Checking audio mode for hostname:', hostname);
    const checkHostname = hostname.replace('www.', '');

    // Check individual blocked sites
    const sites = await getBlockedSites();
    console.log('All sites:', sites);
    const site = sites.find(s => {
      const siteHostname = s.url.replace('www.', '');
      console.log('Comparing:', siteHostname, 'vs', checkHostname, 'audioMode:', s.audioMode);
      return siteHostname === checkHostname && s.audioMode;
    });

    if (site) {
      console.log('Found audio mode site in individual sites:', site);
      sendResponse({ isAudioMode: true });
      return;
    }

    // Check active scheduled lists
    const scheduledLists = await getActiveScheduledLists();
    console.log('Active scheduled lists:', scheduledLists);
    const scheduledMatch = scheduledLists.find(list => {
      if (!list.audioMode) return false;
      return list.sites.some(s => s.replace('www.', '') === checkHostname);
    });

    if (scheduledMatch) {
      console.log('Found audio mode site in scheduled list:', scheduledMatch.name);
      sendResponse({ isAudioMode: true });
      return;
    }

    console.log('No audio mode found for hostname');
    sendResponse({ isAudioMode: false });
  } catch (error) {
    console.error('Error in handleCheckAudioMode:', error);
    sendResponse({ isAudioMode: false });
  }
}

async function handleAddWhitelist(payload) {
  console.log('handleAddWhitelist called with:', payload);
  const { site, url } = payload;
  const sites = await getBlockedSites();
  console.log('Current sites:', sites);
  const siteObj = sites.find(s => s.url === site);
  console.log('Found site object:', siteObj);
  
  if (siteObj) {
    if (!siteObj.whitelist) siteObj.whitelist = [];
    if (!siteObj.whitelist.includes(url)) {
      siteObj.whitelist.push(url);
      console.log('Adding to whitelist:', url);
      await saveBlockedSites(sites);
      console.log('Saved sites with whitelist:', sites);
      
      // Update rules to account for whitelist
      const rules = await generateRules(sites);
      await updateRules(rules);
    }
    return { success: true };
  } else {
    console.error('Site not found:', site);
    throw new Error('Site not found');
  }
}

async function handleRemoveWhitelist(payload, sendResponse) {
  try {
    const { site, url } = payload;
    const sites = await getBlockedSites();
    const siteObj = sites.find(s => s.url === site);
    
    if (siteObj && siteObj.whitelist) {
      siteObj.whitelist = siteObj.whitelist.filter(item => item !== url);
      await saveBlockedSites(sites);
      
      // Update rules
      const rules = await generateRules(sites);
      await updateRules(rules);
      
      sendResponse({ success: true });
    } else {
      sendResponse({ success: false, error: 'Site not found' });
    }
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

async function handleGetWhitelist(site, sendResponse) {
  try {
    const sites = await getBlockedSites();
    const siteObj = sites.find(s => s.url === site);
    sendResponse({ success: true, data: siteObj?.whitelist || [] });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

async function handleCheckWhitelist(payload, sendResponse) {
  try {
    const { hostname, pathname } = payload;
    const sites = await getBlockedSites();
    
    const site = sites.find(s => {
      const siteHostname = s.url.replace('www.', '');
      const checkHostname = hostname.replace('www.', '');
      return siteHostname === checkHostname;
    });
    
    if (site && site.whitelist) {
      const isWhitelisted = site.whitelist.some(pattern => {
        // Check if the current path matches any whitelist pattern
        if (pattern.startsWith('/')) {
          return pathname.includes(pattern) || pathname.startsWith(pattern);
        } else {
          return pathname.includes(pattern);
        }
      });
      sendResponse({ isWhitelisted, isBlocked: !isWhitelisted && !site.audioMode });
    } else {
      sendResponse({ isWhitelisted: false, isBlocked: true });
    }
  } catch (error) {
    sendResponse({ isWhitelisted: false, isBlocked: true });
  }
}

// Site List Handler Functions
async function handleGetSiteLists(sendResponse) {
  try {
    const siteLists = await getSiteLists();
    sendResponse({ success: true, data: siteLists });
  } catch (error) {
    console.error('Error in handleGetSiteLists:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleCreateSiteList(payload, sendResponse) {
  try {
    console.log('Creating site list with payload:', payload);
    const { name, audioMode } = payload;
    
    if (!name || name.trim() === '') {
      sendResponse({ success: false, error: 'List name is required' });
      return;
    }
    
    const newList = {
      id: `list-${Date.now()}`,
      name: name.trim(),
      sites: [],
      audioMode: audioMode || false,
      allowedPages: []
    };
    
    console.log('Saving new list:', newList);
    await saveSiteList(newList);
    console.log('List saved successfully');
    sendResponse({ success: true, data: newList });
  } catch (error) {
    console.error('Error in handleCreateSiteList:', error);
    sendResponse({ success: false, error: error.message || 'Failed to create list' });
  }
}

async function handleDeleteSiteList(id, sendResponse) {
  try {
    await deleteSiteList(id);
    sendResponse({ success: true });
  } catch (error) {
    console.error('Error in handleDeleteSiteList:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleUpdateSiteList(payload, sendResponse) {
  try {
    const { id, updates } = payload;
    const updatedList = await updateSiteList(id, updates);

    // If schedule was updated, regenerate blocking rules
    if (updates.schedule !== undefined) {
      const sites = await getBlockedSites();
      const rules = await generateRules(sites);
      await updateRules(rules);
      console.log('Rules regenerated after schedule update');
    }

    sendResponse({ success: true, data: updatedList });
  } catch (error) {
    console.error('Error in handleUpdateSiteList:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleAddSiteToList(payload, sendResponse) {
  try {
    const { listId, site } = payload;
    const siteLists = await getSiteLists();
    const list = siteLists.find(l => l.id === listId);
    
    if (!list) {
      sendResponse({ success: false, error: 'List not found' });
      return;
    }
    
    if (!list.sites.includes(site)) {
      list.sites.push(site);
      await saveSiteList(list);

      // Regenerate rules if this list has an active schedule
      if (list.schedule && isScheduleActive(list.schedule)) {
        const sites = await getBlockedSites();
        const rules = await generateRules(sites);
        await updateRules(rules);
        console.log('Rules regenerated after adding site to active scheduled list');
      }
    }

    sendResponse({ success: true, data: list });
  } catch (error) {
    console.error('Error in handleAddSiteToList:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleRemoveSiteFromList(payload, sendResponse) {
  try {
    const { listId, site } = payload;
    const siteLists = await getSiteLists();
    const list = siteLists.find(l => l.id === listId);
    
    if (!list) {
      sendResponse({ success: false, error: 'List not found' });
      return;
    }
    
    list.sites = list.sites.filter(s => s !== site);
    await saveSiteList(list);
    
    sendResponse({ success: true, data: list });
  } catch (error) {
    console.error('Error in handleRemoveSiteFromList:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleAddAllowedPage(payload, sendResponse) {
  try {
    const { listId, page } = payload;
    const siteLists = await getSiteLists();
    const list = siteLists.find(l => l.id === listId);
    
    if (!list) {
      sendResponse({ success: false, error: 'List not found' });
      return;
    }
    
    if (!list.allowedPages) {
      list.allowedPages = [];
    }
    
    if (!list.allowedPages.includes(page)) {
      list.allowedPages.push(page);
      await saveSiteList(list);
    }
    
    sendResponse({ success: true, data: list });
  } catch (error) {
    console.error('Error in handleAddAllowedPage:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleRemoveAllowedPage(payload, sendResponse) {
  try {
    const { listId, page } = payload;
    const siteLists = await getSiteLists();
    const list = siteLists.find(l => l.id === listId);
    
    if (!list) {
      sendResponse({ success: false, error: 'List not found' });
      return;
    }
    
    if (list.allowedPages) {
      list.allowedPages = list.allowedPages.filter(p => p !== page);
      await saveSiteList(list);
    }
    
    sendResponse({ success: true, data: list });
  } catch (error) {
    console.error('Error in handleRemoveAllowedPage:', error);
    sendResponse({ success: false, error: error.message });
  }
}

// Schedule Handler Functions
async function handleGetActiveScheduledLists(sendResponse) {
  try {
    const scheduledLists = await getActiveScheduledLists();
    sendResponse({ success: true, data: scheduledLists });
  } catch (error) {
    console.error('Error in handleGetActiveScheduledLists:', error);
    sendResponse({ success: false, error: error.message });
  }
}

// Check if a site should be blocked (fallback for service worker cached pages)
async function handleCheckShouldBlock(payload, sendResponse) {
  try {
    const { hostname } = payload;
    const checkHostname = hostname.replace('www.', '').toLowerCase();
    const isYouTube = checkHostname.includes('youtube.com');
    const redirectUrl = chrome.runtime.getURL('src/pages/blocked.html');

    // Check active timer first
    const activeTimer = await getActiveTimer();
    const timerIsActive = await isTimerActive();

    if (activeTimer && timerIsActive) {
      const siteLists = await getSiteLists();
      const activeList = siteLists.find(list => list.id === activeTimer.siteListId);

      if (activeList && activeList.sites) {
        const siteMatch = activeList.sites.some(site =>
          site.replace('www.', '').toLowerCase() === checkHostname
        );

        if (siteMatch) {
          // If audio mode for YouTube, don't block (content script handles overlay)
          if (activeList.audioMode && isYouTube) {
            sendResponse({ shouldBlock: false });
            return;
          }
          // Block non-YouTube sites or non-audio-mode lists
          sendResponse({ shouldBlock: true, redirectUrl });
          return;
        }
      }
    }

    // Check active scheduled lists
    const scheduledLists = await getActiveScheduledLists();
    for (const list of scheduledLists) {
      const siteMatch = list.sites.some(site =>
        site.replace('www.', '').toLowerCase() === checkHostname
      );

      if (siteMatch) {
        // If audio mode for YouTube, don't block
        if (list.audioMode && isYouTube) {
          sendResponse({ shouldBlock: false });
          return;
        }
        // Block non-YouTube sites or non-audio-mode lists
        sendResponse({ shouldBlock: true, redirectUrl });
        return;
      }
    }

    sendResponse({ shouldBlock: false });
  } catch (error) {
    console.error('Error in handleCheckShouldBlock:', error);
    sendResponse({ shouldBlock: false });
  }
}

// Debug Handler Functions
async function handleDebugGetRules(sendResponse) {
  try {
    const currentRules = await chrome.declarativeNetRequest.getDynamicRules();
    const timer = await getActiveTimer();
    const blockedSites = await getBlockedSites();
    const siteLists = await getSiteLists();

    // Categorize rules by ID range
    const rulesByRange = {
      individual: currentRules.filter(r => r.id >= 1000 && r.id < 50000),
      timer: currentRules.filter(r => r.id >= 50000 && r.id < 100000),
      scheduled: currentRules.filter(r => r.id >= 100000)
    };

    console.log('=== DEBUG: Current Rules ===');
    console.log('Total rules:', currentRules.length);
    console.log('Individual site rules (1000-49999):', rulesByRange.individual.length);
    console.log('Timer rules (50000-99999):', rulesByRange.timer.length);
    console.log('Scheduled rules (100000+):', rulesByRange.scheduled.length);
    console.log('Active timer:', timer);
    console.log('Individual blocked sites:', blockedSites.map(s => s.url));
    console.log('Site lists:', siteLists.map(l => ({ id: l.id, name: l.name, sites: l.sites })));

    // Check for rule conflicts - sites that are in BOTH individual and focus list
    const individualSiteUrls = blockedSites.map(s => s.url.replace('www.', '').toLowerCase());
    siteLists.forEach(list => {
      const overlap = list.sites.filter(site =>
        individualSiteUrls.includes(site.replace('www.', '').toLowerCase())
      );
      if (overlap.length > 0) {
        console.log(`WARNING: Sites in both individual list AND "${list.name}":`, overlap);
      }
    });

    sendResponse({
      success: true,
      data: {
        totalRules: currentRules.length,
        rulesByRange: {
          individual: rulesByRange.individual.length,
          timer: rulesByRange.timer.length,
          scheduled: rulesByRange.scheduled.length
        },
        activeTimer: timer,
        blockedSites: blockedSites.map(s => s.url),
        siteLists: siteLists.map(l => ({ id: l.id, name: l.name, sites: l.sites }))
      }
    });
  } catch (error) {
    console.error('Error in handleDebugGetRules:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleForceClearTimerRules(sendResponse) {
  try {
    // Remove timer from storage
    await chrome.storage.local.remove(['activeTimer']);

    // Clear timer alarms
    await chrome.alarms.clear('focusTimerExpiration');
    await chrome.alarms.clear('timerExpirationCheck');

    // Force-remove ALL timer rules (50000-99999)
    const currentRules = await chrome.declarativeNetRequest.getDynamicRules();
    const timerRuleIds = currentRules.filter(r => r.id >= 50000 && r.id < 100000).map(r => r.id);

    if (timerRuleIds.length > 0) {
      console.log('Force-clearing', timerRuleIds.length, 'timer rules');
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: timerRuleIds,
        addRules: []
      });
    }

    // Regenerate rules
    const sites = await getBlockedSites();
    const rules = await generateRules(sites);
    await updateRules(rules);

    // Update icon
    await updateExtensionIcon(false);

    console.log('Force-cleared timer rules and regenerated', rules.length, 'rules');
    sendResponse({ success: true, clearedRules: timerRuleIds.length });
  } catch (error) {
    console.error('Error in handleForceClearTimerRules:', error);
    sendResponse({ success: false, error: error.message });
  }
}

// Timer Handler Functions
async function handleGetActiveTimer(sendResponse) {
  try {
    // First check and clean any expired timers
    const wasExpired = await checkAndCleanExpiredTimer();
    if (wasExpired) {
      console.log('Timer was expired, returning null');
      sendResponse({ success: true, data: null });
      return;
    }
    
    const timer = await getActiveTimer();
    const isActive = await isTimerActive();
    
    if (timer && isActive) {
      sendResponse({ success: true, data: timer });
    } else {
      sendResponse({ success: true, data: null });
    }
  } catch (error) {
    console.error('Error in handleGetActiveTimer:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleStartTimer(payload, sendResponse) {
  try {
    const { siteListId, duration } = payload;
    
    // Check if site list exists
    const siteLists = await getSiteLists();
    const list = siteLists.find(l => l.id === siteListId);
    
    if (!list) {
      sendResponse({ success: false, error: 'Site list not found' });
      return;
    }
    
    const timer = await startTimer(siteListId, duration);
    
    // Update blocking rules to include timer sites
    const sites = await getBlockedSites();
    const rules = await generateRules(sites);
    await updateRules(rules);

    // Enforce blocking on already-open tabs
    await enforceBlockingOnOpenTabs();

    // Change icon to indicate active timer
    await updateExtensionIcon(true);

    sendResponse({ success: true, data: timer });
  } catch (error) {
    console.error('Error in handleStartTimer:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleStopTimer(sendResponse) {
  try {
    await stopTimer();
    
    // Update blocking rules to remove timer sites and revert to individual sites
    const sites = await getBlockedSites();
    const rules = await generateRules(sites);
    await updateRules(rules);
    
    // Revert icon to normal
    await updateExtensionIcon(false);
    
    sendResponse({ success: true });
  } catch (error) {
    console.error('Error in handleStopTimer:', error);
    sendResponse({ success: false, error: error.message });
  }
}

// Temporary whitelist storage functions (using chrome.storage.session for persistence)
async function getTemporaryWhitelist() {
  const result = await chrome.storage.session.get(['temporaryWhitelist']);
  return result.temporaryWhitelist || {};
}

async function setTemporaryWhitelist(whitelist) {
  await chrome.storage.session.set({ temporaryWhitelist: whitelist });
}

async function cleanupExpiredWhitelist(whitelist) {
  const now = Date.now();
  const cleaned = {};
  let hasExpired = false;
  
  for (const [domain, expireTime] of Object.entries(whitelist)) {
    if (now < expireTime) {
      cleaned[domain] = expireTime;
    } else {
      hasExpired = true;
    }
  }
  
  if (hasExpired) {
    await setTemporaryWhitelist(cleaned);
  }
  
  return cleaned;
}

async function handleDisableAudioModeTemporarily(payload, sendResponse) {
  try {
    const { url } = payload;
    const domain = url.replace('www.', '');
    
    // Get current whitelist and clean up expired entries
    let whitelist = await getTemporaryWhitelist();
    whitelist = await cleanupExpiredWhitelist(whitelist);
    
    // Add to temporary whitelist for 1 minute
    const expireTime = Date.now() + 60000; // 1 minute
    whitelist[domain] = expireTime;
    
    await setTemporaryWhitelist(whitelist);
    
    console.log('Added to temporary whitelist:', domain, 'expires at:', new Date(expireTime));
    sendResponse({ success: true });
  } catch (error) {
    console.error('Error in handleDisableAudioModeTemporarily:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function handleCheckTemporaryWhitelist(payload, sendResponse) {
  try {
    const { url } = payload;
    const domain = url.replace('www.', '');

    // Get current whitelist and clean up expired entries
    let whitelist = await getTemporaryWhitelist();
    whitelist = await cleanupExpiredWhitelist(whitelist);

    const expireTime = whitelist[domain];
    const now = Date.now();
    const isTemporarilyDisabled = expireTime && now < expireTime;
    const remainingTime = isTemporarilyDisabled ? expireTime - now : 0;
    sendResponse({ isTemporarilyDisabled, remainingTime });
  } catch (error) {
    console.error('Error in handleCheckTemporaryWhitelist:', error);
    sendResponse({ isTemporarilyDisabled: false });
  }
}

// Extension icon management
async function updateExtensionIcon(isTimerActive) {
  try {
    console.log('Updating extension icon, timer active:', isTimerActive);
    
    if (isTimerActive) {
      // Use badge to indicate timer is active (more reliable than icon changes)
      await chrome.action.setBadgeText({ text: '⏲' });
      await chrome.action.setBadgeBackgroundColor({ color: '#059669' });
      
      // Also try to change the icon title to provide feedback
      await chrome.action.setTitle({ title: 'Website Blocker - Focus Timer Active' });
    } else {
      // Clear badge and title when timer is not active
      await chrome.action.setBadgeText({ text: '' });
      await chrome.action.setTitle({ title: 'Website Blocker' });
    }
  } catch (error) {
    console.error('Error updating extension icon/badge:', error);
  }
}

// Alarm listener for automatic timer expiration and schedule checks
chrome.alarms.onAlarm.addListener(async (alarm) => {
  console.log('Alarm triggered:', alarm.name, 'at', new Date().toISOString());

  // Handle schedule check alarm
  if (alarm.name === 'scheduleCheck') {
    try {
      const result = await checkScheduleTransitions();
      if (result.schedulesActivated) {
        console.log('Schedules activated, enforcing on open tabs...');
        await enforceBlockingOnOpenTabs();
      }
    } catch (error) {
      console.error('Error in schedule check:', error);
    }
    return;
  }

  if (alarm.name === 'focusTimerExpiration' || alarm.name === 'timerExpirationCheck') {
    if (alarm.name === 'focusTimerExpiration') {
      console.log('Focus timer expired - cleaning up');
    } else {
      console.log('Periodic timer check running');
    }
    
    try {
      // Check if timer has expired and clean it up if needed
      const wasExpired = await checkAndCleanExpiredTimer();
      
      if (wasExpired) {
        console.log('Timer was expired and cleaned up');
        // Clear the periodic check alarm since timer is done
        await chrome.alarms.clear('timerExpirationCheck');
        await chrome.alarms.clear('focusTimerExpiration');
      } else if (alarm.name === 'focusTimerExpiration') {
        // Main alarm fired but timer wasn't expired yet - this shouldn't happen
        console.warn('focusTimerExpiration alarm fired but timer not expired');
      } else {
        // Periodic check - timer is still active
        console.log('Periodic check: timer still active');
      }
    } catch (error) {
      console.error('Error handling alarm:', error);
      // Even on error, try to clear the timer and update rules
      if (alarm.name === 'focusTimerExpiration') {
        try {
          await chrome.storage.local.remove(['activeTimer']);
          await chrome.alarms.clear('focusTimerExpiration');
          await chrome.alarms.clear('timerExpirationCheck');
          // Critical: Update rules to remove timer-based blocking
          const sites = await getBlockedSites();
          const rules = await generateRules(sites);
          await updateRules(rules);
          await updateExtensionIcon(false);
          console.log('Emergency cleanup completed - rules updated');
        } catch (cleanupError) {
          console.error('Error during cleanup:', cleanupError);
        }
      }
    }
  }
});