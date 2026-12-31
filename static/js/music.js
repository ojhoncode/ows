// ============================================
// Music Panel: BitChord-Inspired YouTube Music Player
// Native Theme Styling with Bottom Navigation Bar & Synced Lyrics
// ============================================

if (!document.querySelector('link[href^="/static/css/music.css"]')) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/static/css/music.css?v=20261223aeri5';
  document.head.appendChild(link);
}

let _open = false;
let _playlists = [];
let _activePlaylistId = 'default';
let _playlist = [];
let _activeVideoId = null;
let _audioPlayer = null;
let _isPlaying = false;
let _isScrubbing = false;
let _isShuffle = false;
let _repeatMode = 'off'; // 'off' | 'all' | 'one'
let _deckViewMode = 'lyrics'; // 'lyrics' | 'queue'
let _playbackHistory = [];
let _currentVolume = 0.8;
let _isMuted = false;
try {
  const savedVol = localStorage.getItem('odysseus_music_volume');
  if (savedVol !== null) _currentVolume = Math.max(0, Math.min(1, parseFloat(savedVol)));
} catch (_) {}

// Modern Aeri / ytm-rs Shell Navigation State
let _activeTab = 'play'; // 'play' | 'explore' | 'library'
let _exploreViewMode = 'browse'; // 'browse' | 'search'
let _sidebarCollapsed = true;
let _queueDrawerOpen = false;
let _npOpen = false;
let _navHistory = ['play'];
let _navIndex = 0;
let _exploreCategories = null;
let _isFetchingExplore = false;
let _selectedMoodParams = '';
let _selectedMoodTitle = 'Chill';
try {
  // Sidebar is always compact icon-only (no toggle)
  _queueDrawerOpen = localStorage.getItem('aeri_queue_open') === '1';
} catch (_) {}

// Recently Played History State
let _recentTracks = [];
_loadRecentTracks();

// Last Played Track State (Restored on restart)
let _lastActiveTrack = null;
_loadLastTrack();

function _loadRecentTracks() {
  try {
    const raw = localStorage.getItem('odysseus_music_recent_tracks');
    if (raw) _recentTracks = JSON.parse(raw);
  } catch (e) {
    _recentTracks = [];
  }
}

function _loadLastTrack() {
  try {
    const raw = localStorage.getItem('odysseus_music_last_track');
    if (raw) {
      _lastActiveTrack = JSON.parse(raw);
    } else if (_recentTracks && _recentTracks.length > 0) {
      _lastActiveTrack = _recentTracks[0];
    }
    if (_lastActiveTrack && _lastActiveTrack.videoId && !_activeVideoId) {
      _activeVideoId = _lastActiveTrack.videoId;
    }
  } catch (e) {
    _lastActiveTrack = null;
  }
}

function _saveLastTrack(track) {
  if (!track || !track.videoId) return;
  _lastActiveTrack = {
    videoId: track.videoId,
    title: track.title || 'Track',
    artist: track.artist || 'YouTube Music',
    thumbnail: track.thumbnail || `https://img.youtube.com/vi/${track.videoId}/hqdefault.jpg`,
    duration: track.duration || 0
  };
  try {
    localStorage.setItem('odysseus_music_last_track', JSON.stringify(_lastActiveTrack));
  } catch (e) {}
}

function _addRecentTrack(track) {
  if (!track || !track.videoId) return;
  _recentTracks = _recentTracks.filter(x => x.videoId !== track.videoId);
  const entry = {
    videoId: track.videoId,
    title: track.title || 'Track',
    artist: track.artist || 'YouTube Music',
    thumbnail: track.thumbnail || `https://img.youtube.com/vi/${track.videoId}/hqdefault.jpg`,
    playedAt: Date.now()
  };
  _recentTracks.unshift(entry);
  if (_recentTracks.length > 20) _recentTracks.pop();
  try {
    localStorage.setItem('odysseus_music_recent_tracks', JSON.stringify(_recentTracks));
  } catch (e) {}
  _saveLastTrack(entry);
}

// Feeds & Cache
let _homeSections = [];
let _isFetchingHome = false;
let _hasFetchedHome = false;
// Explored Playlist State (Persists until user chooses another playlist)
let _selectedPlaylist = null;
let _isLoadingPlaylist = false;
_loadExploredPlaylist();

function _loadExploredPlaylist() {
  try {
    const raw = localStorage.getItem('odysseus_explored_playlist');
    if (raw) _selectedPlaylist = JSON.parse(raw);
  } catch (e) {
    _selectedPlaylist = null;
  }
}

function _saveExploredPlaylist() {
  try {
    if (_selectedPlaylist) {
      localStorage.setItem('odysseus_explored_playlist', JSON.stringify(_selectedPlaylist));
    }
  } catch (e) {}
}

let _searchQuery = '';
let _searchFilter = 'songs';
let _searchResults = [];
let _searchSuggestions = [];
let _searchDebounceTimer = null;

let _activeQueueSource = 'local';
let _radioTracks = [];
let _isFetchingRadio = false;
let _radioFetchPromise = null;
let _currentSeedVideoId = null;
let _homeTracks = [];
let _failedVideoIds = new Set();
let _autoNextTriggered = false;
let _isPlayNextBusy = false;
let _playerErrorTimeout = null;
let _trackPlayStartedAt = 0;
let _trackReadyForAutoNext = false;
let _consecutiveErrorCount = 0;
let _inErrorAutoSkip = false;
let _isResolvingAlternative = false;
let _userInitiatedPlayback = false;
let _triedAltVideoIds = new Set();
let _playGeneration = 0;
let _isSwitchingTrack = false;
let _prefetchedVideoIds = new Set();
let _sameTrackRecoveries = 0;
let _resumeSeekAt = 0;
let _lastRecoveryAt = -1;
let _expectedDurationSec = 0;
let _stallWatchdogTimer = null;

function _parseDurationSec(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw !== 'string') return 0;
  const s = raw.trim();
  if (!s) return 0;
  if (/^\d+(\.\d+)?$/.test(s)) return parseFloat(s) || 0;
  const parts = s.split(':').map(n => Number(n.trim()));
  if (parts.some(n => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function _clearStallWatchdog() {
  if (_stallWatchdogTimer) {
    clearTimeout(_stallWatchdogTimer);
    _stallWatchdogTimer = null;
  }
}

function _buildStreamUrl(videoId, trackMeta = null, recoverAttempt = 0) {
  const qParams = new URLSearchParams();
  if (trackMeta?.title) qParams.set('title', trackMeta.title);
  if (trackMeta?.artist) qParams.set('artist', trackMeta.artist);
  if (recoverAttempt > 0) qParams.set('recover', String(recoverAttempt));
  const streamQuery = qParams.toString() ? `?${qParams.toString()}` : '';
  return `/api/music/stream/${videoId}${streamQuery}`;
}

function _recoverCurrentTrackAt(resumeAt, reason = 'interrupted') {
  if (!_audioPlayer || !_activeVideoId || _sameTrackRecoveries >= 3) {
    return false;
  }
  const vid = _activeVideoId;
  const gen = _playGeneration;
  _sameTrackRecoveries += 1;
  _resumeSeekAt = Math.max(0, Number(resumeAt) || 0);
  _lastRecoveryAt = _resumeSeekAt;
  const meta = _getActiveTrack();
  console.warn(`[Music] Recovering ${vid} at ${_resumeSeekAt.toFixed(1)}s (${reason}, try ${_sameTrackRecoveries}/3)`);

  _isSwitchingTrack = true;
  try {
    _audioPlayer.pause();
    _audioPlayer.src = _buildStreamUrl(vid, meta, _sameTrackRecoveries);
    _audioPlayer.load();
  } finally {
    _isSwitchingTrack = false;
  }
  _audioPlayer.play().catch(err => {
    if (gen === _playGeneration) console.warn('[Music] Recovery play error:', err);
  });
  return true;
}

// Library Search State
let _libSearchQuery = '';

// Synced Lyrics State
let _lyricsRaw = null;
let _syncedLyrics = [];
let _activeLyricIndex = -1;
let _isFetchingLyrics = false;
let _lyricsOffsetSec = 0;

const _LYRICS_OFFSETS_KEY = 'odysseus_music_lyrics_offsets';

function _readLyricsOffsetsMap() {
  try {
    const raw = localStorage.getItem(_LYRICS_OFFSETS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function _loadLyricsOffset(videoId) {
  if (!videoId) return 0;
  const map = _readLyricsOffsetsMap();
  const val = parseFloat(map[videoId]);
  if (Number.isNaN(val)) return 0;
  return Math.max(-30, Math.min(30, Math.round(val * 10) / 10));
}

function _saveLyricsOffset(videoId, offsetSec) {
  if (!videoId) return;
  try {
    const map = _readLyricsOffsetsMap();
    const clean = Math.max(-30, Math.min(30, Math.round(offsetSec * 10) / 10));
    if (clean === 0) {
      delete map[videoId];
    } else {
      map[videoId] = clean;
      const keys = Object.keys(map);
      if (keys.length > 200) {
        keys.slice(0, keys.length - 200).forEach(k => delete map[k]);
      }
    }
    localStorage.setItem(_LYRICS_OFFSETS_KEY, JSON.stringify(map));
  } catch (_) {}
}

function _formatLyricsOffset(offsetSec) {
  const clean = Math.round((offsetSec || 0) * 10) / 10;
  if (clean === 0) return '0.0s';
  return `${clean > 0 ? '+' : ''}${clean.toFixed(1)}s`;
}

function _adjustLyricsOffset(deltaSec, reset = false) {
  const next = reset ? 0 : Math.max(-30, Math.min(30, Math.round((_lyricsOffsetSec + deltaSec) * 10) / 10));
  _lyricsOffsetSec = next;
  _saveLyricsOffset(_activeVideoId, next);
  const modal = document.getElementById('music-modal');
  if (modal) {
    const resetBtn = modal.querySelector('#lyrics-offset-reset');
    if (resetBtn) {
      resetBtn.textContent = _formatLyricsOffset(next);
      resetBtn.classList.toggle('is-active', next !== 0);
    }
  }
  const cur = _audioPlayer ? _audioPlayer.currentTime || 0 : 0;
  _syncLyricsHighlight(cur, true);
}

_initSidebarControls();
_initAudioPlayer();

async function _loadPlaylist() {
  try {
    const res = await fetch('/api/prefs/odysseus-music-playlist', { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.value) {
      const val = data.value;
      if (Array.isArray(val)) {
        _playlists = [{ id: 'default', name: 'Default Playlist', tracks: val }];
        _activePlaylistId = 'default';
      } else if (val.playlists) {
        _playlists = val.playlists;
        _activePlaylistId = val.activePlaylistId || 'default';
        if (typeof val.isShuffle === 'boolean') _isShuffle = val.isShuffle;
        if (val.repeatMode) _repeatMode = val.repeatMode;
      } else {
        _playlists = [{ id: 'default', name: 'Default Playlist', tracks: [] }];
        _activePlaylistId = 'default';
      }
    } else {
      _playlists = [{ id: 'default', name: 'Default Playlist', tracks: [] }];
      _activePlaylistId = 'default';
    }
  } catch (e) {
    _playlists = [{ id: 'default', name: 'Default Playlist', tracks: [] }];
    _activePlaylistId = 'default';
  }

  let active = _playlists.find(x => x.id === _activePlaylistId);
  if (!active) {
    active = _playlists[0] || { id: 'default', name: 'Default Playlist', tracks: [] };
    if (!_playlists.find(x => x.id === active.id)) {
      _playlists.push(active);
    }
    _activePlaylistId = active.id;
  }
  _playlist = active.tracks;
}

function _savePlaylist() {
  const payload = {
    activePlaylistId: _activePlaylistId,
    playlists: _playlists,
    isShuffle: _isShuffle,
    repeatMode: _repeatMode
  };
  try {
    fetch('/api/prefs/odysseus-music-playlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ value: payload })
    }).catch(e => console.warn('Playlist sync failed:', e));
  } catch (e) {}
  _updateSidebarUI();
}

function _extractVideoId(url) {
  if (!url) return null;
  if (url.length === 11 && /^[a-zA-Z0-9_-]{11}$/.test(url)) return url;
  const regExp = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/ ]{11})/;
  const match = url.match(regExp);
  return match ? match[1] : null;
}

function _extractPlaylistId(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const listParam = parsed.searchParams.get('list');
    if (listParam) return listParam;
  } catch (e) {}
  const match = url.match(/[?&]list=([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

function _initAudioPlayer() {
  if (_audioPlayer) return;
  _audioPlayer = new Audio();
  _audioPlayer.preload = 'none';
  _audioPlayer.volume = _isMuted ? 0 : _currentVolume;
  // Intentionally do NOT set _audioPlayer.src on boot: keep last played track in UI-ready state until user clicks Play.

  _audioPlayer.addEventListener('play', () => {
    _isPlaying = true;
    _updateAllPlayPauseIcons();
    _renderNowPlayingDeck();
    if (_activeTab === 'player') _renderActiveView();
  });

  _audioPlayer.addEventListener('loadedmetadata', () => {
    const dur = _audioPlayer.duration;
    if (Number.isFinite(dur) && dur > 0) {
      _expectedDurationSec = Math.max(_expectedDurationSec || 0, dur);
    }
    if (_resumeSeekAt > 0.5) {
      const target = (Number.isFinite(dur) && dur > 1)
        ? Math.min(_resumeSeekAt, Math.max(0, dur - 1))
        : _resumeSeekAt;
      _resumeSeekAt = 0;
      try { _audioPlayer.currentTime = target; } catch (_) {}
    }
  });

  // Reset error streak only once audio frames actually begin playing
  _audioPlayer.addEventListener('playing', () => {
    _clearStallWatchdog();
    _consecutiveErrorCount = 0;
    if (_activeVideoId) {
      _failedVideoIds.delete(_activeVideoId);
    }
    _prefetchNextTrack();
  });

  const _armStallWatchdog = () => {
    _clearStallWatchdog();
    if (!_userInitiatedPlayback || !_isPlaying || !_activeVideoId) return;
    const snapGen = _playGeneration;
    const snapVid = _activeVideoId;
    const snapTime = _audioPlayer.currentTime || 0;
    _stallWatchdogTimer = setTimeout(() => {
      _stallWatchdogTimer = null;
      if (snapGen !== _playGeneration || snapVid !== _activeVideoId || !_isPlaying || _audioPlayer.paused) return;
      if (Math.abs((_audioPlayer.currentTime || 0) - snapTime) < 0.25) {
        _recoverCurrentTrackAt(snapTime, 'stalled');
      }
    }, 12000);
  };
  _audioPlayer.addEventListener('stalled', _armStallWatchdog);
  _audioPlayer.addEventListener('waiting', _armStallWatchdog);

  _audioPlayer.addEventListener('pause', () => {
    _clearStallWatchdog();
    if (_isSwitchingTrack) return;
    _isPlaying = false;
    _updateAllPlayPauseIcons();
    _renderNowPlayingDeck();
    if (_activeTab === 'player') _renderActiveView();
  });

  _audioPlayer.addEventListener('timeupdate', () => {
    _clearStallWatchdog();
    if (_isScrubbing) return;
    const current = _audioPlayer.currentTime || 0;
    const duration = _audioPlayer.duration || 0;
    if (_lastRecoveryAt >= 0 && current > _lastRecoveryAt + 15) {
      _sameTrackRecoveries = 0;
      _lastRecoveryAt = -1;
    }
    _updateProgressUI(current, duration);
    _syncLyricsHighlight(current);
  });

  _audioPlayer.addEventListener('ended', () => {
    _clearStallWatchdog();
    const endedGen = _playGeneration;
    const current = _audioPlayer.currentTime || 0;
    const audioDur = (Number.isFinite(_audioPlayer.duration) && _audioPlayer.duration > 0) ? _audioPlayer.duration : 0;
    const expectedDur = Math.max(audioDur, _expectedDurationSec || 0);

    // ytm-rs recovery pattern: if upstream dropped mid-song, resume from current position instead of skipping
    if (_userInitiatedPlayback && current > 1.5 && expectedDur > 20 && current < expectedDur - 8) {
      if (_recoverCurrentTrackAt(current, 'premature-end')) {
        return;
      }
    }

    console.log('[Music] Audio track ended naturally');
    _isPlaying = false;
    _updateAllPlayPauseIcons();
    if (endedGen === _playGeneration) {
      _playNext(true);
    }
  });

  _audioPlayer.addEventListener('error', (e) => {
    _clearStallWatchdog();
    // Ignore abort errors caused by switching tracks (Next/Previous/Track click)
    if (_isSwitchingTrack || (_audioPlayer.error && _audioPlayer.error.code === 1)) {
      return;
    }
    if (!_audioPlayer.getAttribute('src')) {
      return;
    }
    console.warn('[Music] Direct audio playback error:', e);
    if (!_userInitiatedPlayback) {
      // Never auto-skip or auto-play if playback was not triggered by user interaction
      _isPlaying = false;
      _updateAllPlayPauseIcons();
      return;
    }
    const errGen = _playGeneration;
    const failedVid = _activeVideoId;
    const failedTrack = _getActiveTrack();
    const resumeAt = _audioPlayer.currentTime || 0;

    // 1. Mid-song drop: keep retrying current track at its stopped position; hold rather than auto-skipping away
    if (resumeAt > 2) {
      if (_recoverCurrentTrackAt(resumeAt, 'mid-song-error')) {
        return;
      }
      _isPlaying = false;
      _updateAllPlayPauseIcons();
      _renderNowPlayingDeck();
      if (_activeTab === 'player') _renderActiveView();
      if (window.uiModule?.showToast) {
        window.uiModule.showToast('Lagu terputus di tengah pemutaran. Tekan Play untuk melanjutkan.', 'warning');
      }
      return;
    }

    // 2. Start-of-track error: refresh URL cleanly once before seeking alternatives
    if (_sameTrackRecoveries < 1 && _recoverCurrentTrackAt(0, 'initial-refresh')) {
      return;
    }

    if (failedVid) {
      _failedVideoIds.add(failedVid);
    }

    // Try BitChord-style same-track playable audio fallback once for the user-chosen track (never during cascade skips)
    if (failedVid && failedTrack?.title && !_inErrorAutoSkip && !_triedAltVideoIds.has(failedVid) && !_isResolvingAlternative) {
      _triedAltVideoIds.add(failedVid);
      _isResolvingAlternative = true;
      (async () => {
        try {
          const url = `/api/music/resolve-playable?title=${encodeURIComponent(failedTrack.title)}&artist=${encodeURIComponent(failedTrack.artist || '')}&exclude_id=${encodeURIComponent(failedVid)}`;
          const res = await fetch(url, { credentials: 'same-origin' });
          if (errGen !== _playGeneration || _activeVideoId !== failedVid) {
            return;
          }
          if (res.ok) {
            const data = await res.json();
            const alt = data?.track;
            if (errGen !== _playGeneration || _activeVideoId !== failedVid) {
              return;
            }
            if (alt && alt.videoId && !_failedVideoIds.has(alt.videoId)) {
              _triedAltVideoIds.add(alt.videoId);
              _inErrorAutoSkip = true;
              _playVideo(alt.videoId, _activeQueueSource, { ...failedTrack, videoId: alt.videoId, thumbnail: alt.thumbnail || failedTrack.thumbnail });
              return;
            }
          }
        } catch (_) {} finally {
          _isResolvingAlternative = false;
          setTimeout(() => { _inErrorAutoSkip = false; }, 100);
        }
        if (errGen === _playGeneration && _activeVideoId === failedVid) {
          _scheduleErrorNext(errGen, failedVid);
        }
      })();
      return;
    }

    _scheduleErrorNext(errGen, failedVid);
  });
}

function _scheduleErrorNext(expectedGen = _playGeneration, expectedVid = _activeVideoId) {
  if (expectedGen !== _playGeneration || _activeVideoId !== expectedVid) {
    return;
  }
  _consecutiveErrorCount = (_consecutiveErrorCount || 0) + 1;
  if (_consecutiveErrorCount >= 2) {
    console.error('[Music] Consecutive playback errors reached limit. Pausing.');
    _isPlaying = false;
    _inErrorAutoSkip = false;
    _updateAllPlayPauseIcons();
    _renderNowPlayingDeck();
    if (_activeTab === 'player') _renderActiveView();
    if (window.uiModule?.showToast) {
      window.uiModule.showToast('Lagu gagal dimuat. Pemutaran dihentikan agar tidak melewati daftar putar.', 'warning');
    }
    return;
  }
  if (_playerErrorTimeout) clearTimeout(_playerErrorTimeout);
  _playerErrorTimeout = setTimeout(() => {
    _playerErrorTimeout = null;
    if (expectedGen !== _playGeneration || _activeVideoId !== expectedVid) {
      return;
    }
    _inErrorAutoSkip = true;
    Promise.resolve(_playNext(true)).finally(() => {
      setTimeout(() => {
        _inErrorAutoSkip = false;
      }, 100);
    });
  }, 1200);
}

function _togglePlayPause() {
  _initAudioPlayer();
  if (_playerErrorTimeout) {
    clearTimeout(_playerErrorTimeout);
    _playerErrorTimeout = null;
  }
  if (_audioPlayer.paused) {
    _userInitiatedPlayback = true;
    if (!_audioPlayer.src && _activeVideoId) {
      _playVideo(_activeVideoId);
    } else {
      _audioPlayer.play().catch(e => console.warn('[Music] Play error:', e));
    }
  } else {
    _audioPlayer.pause();
  }
}

function _updateProgressUI(current, duration) {
  const modal = document.getElementById('music-modal');
  if (!modal) return;
  const currentEl = modal.querySelector('#player-time-current');
  const totalEl = modal.querySelector('#player-time-total');
  const slider = modal.querySelector('#player-progress');
  const fill = modal.querySelector('#aeri-progress-fill');
  if (currentEl) currentEl.textContent = _formatTime(current);
  if (totalEl) totalEl.textContent = _formatTime(duration);
  if (slider && duration > 0 && !_isScrubbing) {
    const pct = Math.max(0, Math.min(100, (current / duration) * 100));
    slider.value = pct;
    if (fill) fill.style.width = `${pct}%`;
  }
}

function _formatTime(sec) {
  if (isNaN(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

function _toggleShuffle() {
  _isShuffle = !_isShuffle;
  _savePlaylist();
  _renderNowPlayingDeck();
  _renderActiveView();
}

function _toggleRepeat() {
  if (_repeatMode === 'off') _repeatMode = 'all';
  else if (_repeatMode === 'all') _repeatMode = 'one';
  else _repeatMode = 'off';
  _savePlaylist();
  _renderNowPlayingDeck();
  _renderActiveView();
}

function _syncVolumeIcons() {
  const modal = document.getElementById('music-modal');
  if (!modal) return;
  const muteBtn = modal.querySelector('#bar-mute-btn');
  const vol = _isMuted ? 0 : _currentVolume;
  if (muteBtn) {
    muteBtn.setAttribute('aria-label', vol <= 0.01 ? 'Unmute audio' : 'Mute audio');
    muteBtn.innerHTML = vol <= 0.01
      ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
      : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
  }
}

function _setVolume(vol, skipRender = false) {
  _currentVolume = Math.max(0, Math.min(1, vol));
  _isMuted = false;
  if (_audioPlayer) _audioPlayer.volume = _currentVolume;
  try { localStorage.setItem('odysseus_music_volume', String(_currentVolume)); } catch (_) {}
  if (skipRender) _syncVolumeIcons();
  else _renderNowPlayingDeck();
}

function _toggleMute() {
  _isMuted = !_isMuted;
  if (_audioPlayer) _audioPlayer.volume = _isMuted ? 0 : _currentVolume;
  _renderNowPlayingDeck();
}

function _getActiveTrack() {
  if (!_activeVideoId) return null;
  const queues = [
    _getActiveQueue(),
    _selectedPlaylist && _selectedPlaylist.tracks ? _selectedPlaylist.tracks : null,
    _homeTracks,
    _recentTracks,
    _radioTracks,
    _searchResults,
    _playlist
  ];
  for (const q of queues) {
    if (Array.isArray(q)) {
      const found = q.find(x => x && x.videoId === _activeVideoId);
      if (found) return found;
    }
  }
  if (_lastActiveTrack && _lastActiveTrack.videoId === _activeVideoId) {
    return _lastActiveTrack;
  }
  return null;
}

function _getActiveQueue() {
  if (_activeQueueSource === 'explore') return _selectedPlaylist && _selectedPlaylist.tracks ? _selectedPlaylist.tracks : _playlist;
  if (_activeQueueSource === 'search_songs') return _searchResults;
  if (_activeQueueSource === 'radio') return _radioTracks;
  if (_activeQueueSource === 'recent') return _recentTracks && _recentTracks.length > 0 ? _recentTracks : _playlist;
  if (_activeQueueSource === 'play' || _activeQueueSource === 'home') return _homeTracks && _homeTracks.length > 0 ? _homeTracks : _playlist;
  return _playlist;
}

function _playPrevious() {
  if (_playbackHistory.length > 0) {
    const prevVid = _playbackHistory.pop();
    _playVideo(prevVid, _activeQueueSource);
    return;
  }
  const list = _getActiveQueue();
  if (list && list.length > 0) {
    const idx = list.findIndex(x => x.videoId === _activeVideoId);
    if (idx > 0) {
      _playVideo(list[idx - 1].videoId, _activeQueueSource);
    } else {
      _playVideo(list[list.length - 1].videoId, _activeQueueSource);
    }
  }
}

async function _triggerSeedRadio(seedVideoId, trackMeta = null) {
  if (!seedVideoId) return [];
  _currentSeedVideoId = seedVideoId;
  _activeQueueSource = 'radio';

  if (!trackMeta) {
    trackMeta = _getActiveTrack() || { videoId: seedVideoId };
  }

  _isFetchingRadio = true;
  const titleParam = trackMeta?.title ? `&title=${encodeURIComponent(trackMeta.title)}` : '';
  const artistParam = trackMeta?.artist ? `&artist=${encodeURIComponent(trackMeta.artist)}` : '';

  _radioFetchPromise = (async () => {
    try {
      const res = await fetch(`/api/music/related/${seedVideoId}?limit=25${titleParam}${artistParam}`, { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        if (data && data.success && Array.isArray(data.tracks)) {
          const validTracks = data.tracks.filter(t => t && t.videoId && t.videoId !== seedVideoId && !_failedVideoIds.has(t.videoId));
          if (validTracks.length > 0) {
            _radioTracks = validTracks;
            console.log(`[Music] Seed radio loaded: ${_radioTracks.length} tracks matching genre for ${trackMeta?.title || seedVideoId}`);
            return _radioTracks;
          }
        }
      }
    } catch (err) {
      console.warn('[Music] Error loading seed radio:', err);
    } finally {
      _isFetchingRadio = false;
    }
    return _radioTracks;
  })();

  return _radioFetchPromise;
}

async function _extendRadioQueue(newSeedVideoId, trackMeta = null) {
  if (!newSeedVideoId || _isFetchingRadio) return;
  _isFetchingRadio = true;
  const titleParam = trackMeta?.title ? `&title=${encodeURIComponent(trackMeta.title)}` : '';
  const artistParam = trackMeta?.artist ? `&artist=${encodeURIComponent(trackMeta.artist)}` : '';

  try {
    const res = await fetch(`/api/music/related/${newSeedVideoId}?limit=25${titleParam}${artistParam}`, { credentials: 'same-origin' });
    if (res.ok) {
      const data = await res.json();
      if (data && data.success && Array.isArray(data.tracks)) {
        const existingIds = new Set((_radioTracks || []).map(t => t.videoId));
        const newTracks = data.tracks.filter(t =>
          t && t.videoId &&
          t.videoId !== _activeVideoId &&
          !existingIds.has(t.videoId) &&
          !_playbackHistory.includes(t.videoId) &&
          !_failedVideoIds.has(t.videoId)
        );
        if (newTracks.length > 0) {
          _radioTracks = (_radioTracks || []).concat(newTracks);
          console.log(`[Music] Radio extended: added ${newTracks.length} new genre-matched tracks (total: ${_radioTracks.length})`);
        }
      }
    }
  } catch (err) {
    console.warn('[Music] Error extending radio queue:', err);
  } finally {
    _isFetchingRadio = false;
  }
}

function _playWithGenreRadio(videoId, trackMeta = null) {
  if (!videoId) return;
  if (trackMeta) {
    _lastActiveTrack = {
      videoId: videoId,
      title: trackMeta.title || `Track ${videoId}`,
      artist: trackMeta.artist || 'YouTube Music',
      duration: trackMeta.duration || '0:00',
      thumbnail: trackMeta.thumbnail || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
    };
    _saveLastTrack(_lastActiveTrack);
  }
  _playVideo(videoId, 'radio', trackMeta);
  _triggerSeedRadio(videoId, trackMeta);
}

async function _playNext(isAutoEnd = false) {
  if (_isPlayNextBusy) return;
  _isPlayNextBusy = true;
  try {
    // 1. Repeat One handler (avoid looping forever if the track failed)
    if (isAutoEnd && _repeatMode === 'one' && _activeVideoId && !_failedVideoIds.has(_activeVideoId)) {
      _playVideo(_activeVideoId);
      return;
    }

    // 2. Radio / Autoplay Mode (Spotify / BitChord genre-matched flow)
    if (_activeQueueSource === 'radio') {
      // If radio tracks are still being fetched, wait briefly for the response
      if ((!_radioTracks || _radioTracks.length === 0) && _isFetchingRadio && _radioFetchPromise) {
        try {
          await Promise.race([
            _radioFetchPromise,
            new Promise(resolve => setTimeout(resolve, 1500))
          ]);
        } catch (e) {}
      }

      // Filter unplayed genre-matched candidates
      let available = (_radioTracks || []).filter(t =>
        t && t.videoId &&
        t.videoId !== _activeVideoId &&
        !_playbackHistory.includes(t.videoId) &&
        !_failedVideoIds.has(t.videoId)
      );

      // If available pool is exhausted, fetch more or relax history constraint
      if (available.length === 0) {
        if (_activeVideoId) {
          await _triggerSeedRadio(_activeVideoId, _getActiveTrack());
          available = (_radioTracks || []).filter(t =>
            t && t.videoId &&
            t.videoId !== _activeVideoId &&
            !_playbackHistory.includes(t.videoId) &&
            !_failedVideoIds.has(t.videoId)
          );
        }

        // If still empty, allow tracks played older than the last 5 tracks
        if (available.length === 0) {
          const recentExclusions = _playbackHistory.slice(-5);
          available = (_radioTracks || []).filter(t =>
            t && t.videoId &&
            t.videoId !== _activeVideoId &&
            !recentExclusions.includes(t.videoId) &&
            !_failedVideoIds.has(t.videoId)
          );
        }

        // Ultimate fallback within radio tracks
        if (available.length === 0 && _radioTracks && _radioTracks.length > 0) {
          available = _radioTracks.filter(t => t && t.videoId && t.videoId !== _activeVideoId && !_failedVideoIds.has(t.videoId));
        }
      }

      // Pick a random track from the top genre candidates window (top 8)
      if (available.length > 0) {
        const poolSize = Math.min(available.length, 8);
        const pool = available.slice(0, poolSize);
        const picked = pool[Math.floor(Math.random() * pool.length)];

        if (_activeVideoId) {
          _playbackHistory.push(_activeVideoId);
          if (_playbackHistory.length > 50) _playbackHistory.shift();
        }

        // Infinite continuity: replenish radio pool in background when <= 5 tracks remain
        if (available.length <= 5) {
          _extendRadioQueue(picked.videoId, picked);
        }

        _playVideo(picked.videoId, 'radio', picked);
        return;
      }
    }

    // 3. User Library Playlist or Explored Playlist
    const rawQueue = _getActiveQueue();
    let queue = (rawQueue || []).filter(t => t && t.videoId && !_failedVideoIds.has(t.videoId));

    if (queue.length === 0) {
      const fallbacks = [
        _selectedPlaylist && _selectedPlaylist.tracks ? _selectedPlaylist.tracks : null,
        _homeTracks,
        _recentTracks,
        _playlist
      ];
      for (const fb of fallbacks) {
        const valid = (fb || []).filter(t => t && t.videoId && !_failedVideoIds.has(t.videoId));
        if (valid.length > 0) {
          queue = valid;
          break;
        }
      }
    }

    const currentIdx = queue.findIndex(x => x.videoId === _activeVideoId);

    // Shuffle mode inside active playlist
    if (_isShuffle && queue.length > 1) {
      const candidates = queue.filter(t => t.videoId !== _activeVideoId);
      if (candidates.length > 0) {
        const unplayed = candidates.filter(t => !_playbackHistory.includes(t.videoId));
        const pool = unplayed.length > 0 ? unplayed : candidates;
        const picked = pool[Math.floor(Math.random() * pool.length)];
        if (_activeVideoId) {
          _playbackHistory.push(_activeVideoId);
          if (_playbackHistory.length > 50) _playbackHistory.shift();
        }
        _playVideo(picked.videoId, _activeQueueSource, picked);
        return;
      }
    }

    // Sequential playback in playlist
    if (currentIdx !== -1 && currentIdx + 1 < queue.length) {
      if (_activeVideoId) {
        _playbackHistory.push(_activeVideoId);
        if (_playbackHistory.length > 50) _playbackHistory.shift();
      }
      _playVideo(queue[currentIdx + 1].videoId, _activeQueueSource, queue[currentIdx + 1]);
      return;
    }

    // Repeat All in playlist
    if (_repeatMode === 'all' && queue.length > 0) {
      if (_activeVideoId) {
        _playbackHistory.push(_activeVideoId);
        if (_playbackHistory.length > 50) _playbackHistory.shift();
      }
      _playVideo(queue[0].videoId, _activeQueueSource, queue[0]);
      return;
    }

    // 4. Playlist Finished: Seamless Transition to Genre Radio Autoplay
    // When a playlist reaches the end without repeat, start genre-matched radio
    if (_activeVideoId) {
      console.log('[Music] Playlist finished: transitioning to genre radio autoplay');
      const activeMeta = _getActiveTrack();
      await _triggerSeedRadio(_activeVideoId, activeMeta);
      _activeQueueSource = 'radio';

      const available = (_radioTracks || []).filter(t =>
        t && t.videoId &&
        t.videoId !== _activeVideoId &&
        !_playbackHistory.includes(t.videoId) &&
        !_failedVideoIds.has(t.videoId)
      );

      if (available.length > 0) {
        const poolSize = Math.min(available.length, 8);
        const pool = available.slice(0, poolSize);
        const picked = pool[Math.floor(Math.random() * pool.length)];
        _playbackHistory.push(_activeVideoId);
        if (_playbackHistory.length > 50) _playbackHistory.shift();
        _playVideo(picked.videoId, 'radio', picked);
        return;
      }
    }

    // 5. Ultimate Safety Fallback
    const candidatePools = [
      queue,
      _selectedPlaylist && _selectedPlaylist.tracks ? _selectedPlaylist.tracks : null,
      _playlist,
      _homeTracks,
      _recentTracks
    ];
    for (const pool of candidatePools) {
      const valid = (pool || []).filter(t => t && t.videoId && !_failedVideoIds.has(t.videoId));
      if (valid.length > 0) {
        const nextPick = valid.find(t => t.videoId !== _activeVideoId) || valid[0];
        if (_activeVideoId) {
          _playbackHistory.push(_activeVideoId);
          if (_playbackHistory.length > 50) _playbackHistory.shift();
        }
        _playVideo(nextPick.videoId, _activeQueueSource, nextPick);
        return;
      }
    }

    console.warn('[Music] No candidate track available to play next');
  } finally {
    setTimeout(() => {
      _isPlayNextBusy = false;
    }, 400);
  }
}

function _getUpcomingTrackId() {
  if (_activeQueueSource === 'radio') {
    const avail = (_radioTracks || []).filter(t =>
      t && t.videoId && t.videoId !== _activeVideoId && !_playbackHistory.includes(t.videoId) && !_failedVideoIds.has(t.videoId)
    );
    return avail.length > 0 ? avail[0].videoId : null;
  }
  const rawQueue = _getActiveQueue() || [];
  const queue = rawQueue.filter(t => t && t.videoId && !_failedVideoIds.has(t.videoId));
  const idx = queue.findIndex(t => t.videoId === _activeVideoId);
  if (idx !== -1 && idx + 1 < queue.length) {
    return queue[idx + 1].videoId;
  }
  if (_repeatMode === 'all' && queue.length > 0 && queue[0].videoId !== _activeVideoId) {
    return queue[0].videoId;
  }
  return null;
}

function _prefetchNextTrack() {
  const nextVid = _getUpcomingTrackId();
  if (!nextVid || _prefetchedVideoIds.has(nextVid)) return;
  _prefetchedVideoIds.add(nextVid);
  if (_prefetchedVideoIds.size > 40) _prefetchedVideoIds.clear();
  fetch(`/api/music/prefetch/${encodeURIComponent(nextVid)}`, {
    method: 'POST',
    credentials: 'same-origin'
  }).catch(() => {});
}

function _playVideo(videoId, queueSource = null, trackMeta = null) {
  if (!videoId) return;
  _playGeneration += 1;
  _userInitiatedPlayback = true;
  _initAudioPlayer();
  if (queueSource) _activeQueueSource = queueSource;
  _activeVideoId = videoId;
  _activeLyricIndex = -1;
  _syncedLyrics = [];
  _lyricsRaw = null;
  _lyricsOffsetSec = _loadLyricsOffset(videoId);
  _isPlaying = true;
  if (!_inErrorAutoSkip) {
    _consecutiveErrorCount = 0;
    _failedVideoIds.delete(videoId);
  }
  _updateProgressUI(0, 0);

  if (_playerErrorTimeout) {
    clearTimeout(_playerErrorTimeout);
    _playerErrorTimeout = null;
  }

  if (trackMeta) {
    _lastActiveTrack = {
      videoId: videoId,
      title: trackMeta.title || `Track ${videoId}`,
      artist: trackMeta.artist || 'YouTube Music',
      duration: trackMeta.duration || '0:00',
      thumbnail: trackMeta.thumbnail || `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`
    };
    _saveLastTrack(_lastActiveTrack);
  }

  const metaForStream = trackMeta || _getActiveTrack();
  _sameTrackRecoveries = 0;
  _resumeSeekAt = 0;
  _lastRecoveryAt = -1;
  _expectedDurationSec = _parseDurationSec(metaForStream?.duration || trackMeta?.duration);
  _clearStallWatchdog();

  // Pause and swap audio source cleanly without firing stale abort/pause glitches
  _isSwitchingTrack = true;
  try {
    _audioPlayer.pause();
    _audioPlayer.src = _buildStreamUrl(videoId, metaForStream, 0);
    _audioPlayer.load();
  } finally {
    _isSwitchingTrack = false;
  }
  _audioPlayer.play().catch(err => {
    console.warn('[Music] Play error / autoplay restriction:', err);
  });

  _updateAllPlayPauseIcons();
  _updateNavTabStyles();
  _renderNowPlayingDeck();
  _renderActiveView();

  const activeTrack = _getActiveTrack();
  if (activeTrack) {
    _addRecentTrack(activeTrack);
  } else {
    _addRecentTrack({ videoId: videoId, title: `Track ${videoId}`, artist: 'YouTube Music' });
  }
  _fetchLyrics(videoId, activeTrack?.title, activeTrack?.artist);
}

async function _initSidebarControls() {
  const playPauseBtn = document.getElementById('sidebar-music-play-pause');
  const nextBtn = document.getElementById('sidebar-music-next');
  if (playPauseBtn) playPauseBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    _togglePlayPause();
  });
  if (nextBtn) nextBtn.addEventListener('click', (e) => { e.stopPropagation(); _playNext(false); });

  await _loadPlaylist();
  if (_playlist.length > 0 && !_activeVideoId) {
    _activeVideoId = _playlist[0].videoId;
  }
  _updateSidebarUI();
}

function _updateSidebarUI() {
  const container = document.getElementById('sidebar-music-controls');
  const playIcon = document.getElementById('sidebar-icon-play');
  const pauseIcon = document.getElementById('sidebar-icon-pause');
  if (!container) return;

  container.style.display = _activeVideoId ? 'flex' : 'none';
  if (playIcon && pauseIcon) {
    playIcon.style.display = _isPlaying ? 'none' : 'block';
    pauseIcon.style.display = _isPlaying ? 'block' : 'none';
  }
}

// --- Synced Lyrics Logic ---
async function _fetchLyrics(videoId, title, artist) {
  _isFetchingLyrics = true;
  _syncedLyrics = [];
  _lyricsRaw = null;
  try {
    let url = `/api/music/lyrics/${videoId}`;
    if (title) url += `?title=${encodeURIComponent(title)}&artist=${encodeURIComponent(artist || '')}`;
    const res = await fetch(url, { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.success && data.lyrics) {
      _lyricsRaw = data.lyrics;
      _parseLyrics(data.lyrics);
    }
  } catch (e) {
    console.error('Failed to fetch lyrics:', e);
  } finally {
    _isFetchingLyrics = false;
    _renderNowPlayingDeck();
    if (_activeTab === 'player') _renderActiveView();
    try {
      window.dispatchEvent(new CustomEvent('odysseus:music-lyrics', {
        detail: {
          videoId,
          title,
          artist,
          syncedLyrics: _syncedLyrics,
          rawLyrics: _lyricsRaw,
          activeIndex: _activeLyricIndex
        }
      }));
    } catch (_) {}
  }
}

function _parseLyrics(rawText) {
  const lines = rawText.split('\n');
  const parsed = [];
  const timeRegex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]/;

  lines.forEach(line => {
    const match = line.match(timeRegex);
    if (match) {
      const min = parseInt(match[1], 10);
      const sec = parseInt(match[2], 10);
      const ms = parseInt(match[3], 10);
      const timeSec = min * 60 + sec + ms / (match[3].length === 3 ? 1000 : 100);
      const text = line.replace(timeRegex, '').trim();
      if (text) parsed.push({ timeSec, text });
    }
  });

  _syncedLyrics = parsed;
}

const _COMIC_SMALL_WORDS = new Set([
  'dari', 'dan', 'yang', 'ini', 'itu', 'nya', 'pun', 'tak', 'kan'
]);

function _splitComicRows(words) {
  const n = words.length;
  if (n === 0) return [];
  // Kalimat pendek (>=3 kata): minimal 3 baris; kalimat panjang: maksimal 8 baris agar font tetap besar
  let targetRows;
  if (n <= 2) targetRows = n;
  else if (n <= 6) targetRows = 3;
  else if (n <= 9) targetRows = 4;
  else if (n <= 12) targetRows = 5;
  else if (n <= 15) targetRows = 6;
  else if (n <= 18) targetRows = 7;
  else targetRows = 8;

  const totalChars = words.reduce((acc, w) => acc + w.length + 1, 0);
  const targetChars = totalChars / targetRows;
  const rows = [];
  let cur = [];
  let curChars = 0;

  for (let i = 0; i < n; i++) {
    const w = words[i];
    const wLen = w.length + 1;
    const wordsLeft = n - i;
    const rowsLeft = targetRows - rows.length;
    if (
      cur.length > 0 &&
      rowsLeft > 1 &&
      (wordsLeft <= rowsLeft - 1 || (curChars + wLen * 0.45 > targetChars && wordsLeft >= rowsLeft))
    ) {
      rows.push(cur);
      cur = [w];
      curChars = wLen;
    } else {
      cur.push(w);
      curChars += wLen;
    }
  }
  if (cur.length > 0) rows.push(cur);
  while (rows.length > 8) {
    const last = rows.pop();
    rows[rows.length - 1].push(...last);
  }
  return rows;
}

function _renderComicWordsHtml(text, lineIdx) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { html: '', rowCount: 0 };
  let maxLen = 0;
  let heroIdx = 0;
  words.forEach((w, i) => {
    const bare = w.replace(/[^\p{L}\p{N}]/gu, '');
    if (bare.length > maxLen) {
      maxLen = bare.length;
      heroIdx = i;
    }
  });
  const rows = _splitComicRows(words);
  let wIdx = 0;
  let prevFont = -1;
  const html = rows.map(rowWords => {
    const inner = rowWords.map(word => {
      const bare = word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
      const isTinyPop = (bare.length >= 1 && bare.length <= 2) || bare === 'the';
      const isSmall = !isTinyPop && _COMIC_SMALL_WORDS.has(bare) && !/[!?]/.test(word);
      const isBang = /[!?]/.test(word);
      let sizeTier = 'md';
      if (isTinyPop || isBang || (wIdx === heroIdx && maxLen >= 4)) {
        sizeTier = 'xl';
      } else if (isSmall) {
        sizeTier = 'sm';
      } else if ((wIdx + lineIdx) % 3 === 0) {
        sizeTier = 'lg';
      }
      // Pick a random comic font per word (0..4: Ohmanly, Hey Comic, Kenjiro, Comic Neue Sans, Ngaco)
      let f = Math.floor(Math.random() * 5);
      if (f === prevFont) f = (f + 1 + Math.floor(Math.random() * 4)) % 5;
      prevFont = f;
      const c = (wIdx * 5 + lineIdx * 2) % 6;
      const s = (wIdx * 3 + lineIdx + 1) % 6;
      const delayMs = Math.min(wIdx * 45, 360);
      wIdx += 1;
      return `<span class="music-comic-word" data-wfont="${f}" data-wcolor="${c}" data-wstyle="${s}" data-wsize="${sizeTier}" style="--cw-delay:${delayMs}ms;">${_escapeHtml(word)}</span>`;
    }).join('');
    return `<span class="music-comic-row">${inner}</span>`;
  }).join('');
  return { html, rowCount: rows.length };
}

function _fitComicLineSize(modal) {
  const wrap = modal.querySelector('#music-synced-lyrics-container');
  const stage = modal.querySelector('#music-comic-stage');
  const lineBtn = modal.querySelector('#music-comic-line');
  if (!stage || !lineBtn) return;

  // Reset inline override so CSS base size per row count applies
  lineBtn.style.removeProperty('--comic-line-size');
  const availW = Math.max(180, stage.clientWidth - 28);
  const rows = lineBtn.querySelectorAll('.music-comic-row');
  if (!rows.length) return;

  const isMobile = window.innerWidth <= 920;
  const wrapH = wrap && wrap.clientHeight > 120 ? wrap.clientHeight - 88 : 0;
  const maxH = Math.max(140, isMobile ? window.innerHeight * 0.38 : (wrapH || window.innerHeight * 0.56));

  let curPx = parseFloat(getComputedStyle(lineBtn).fontSize) || 32;
  for (let pass = 0; pass < 3; pass++) {
    let maxRowW = 0;
    rows.forEach(r => {
      if (r.scrollWidth > maxRowW) maxRowW = r.scrollWidth;
    });
    const curH = lineBtn.scrollHeight;
    let ratio = 1;
    if (maxRowW > availW) ratio = Math.min(ratio, (availW / maxRowW) * 0.92);
    if (curH > maxH) ratio = Math.min(ratio, (maxH / curH) * 0.92);
    if (ratio >= 0.99) break;
    const nextPx = Math.max(11, curPx * ratio);
    if (Math.abs(nextPx - curPx) < 0.5) break;
    curPx = nextPx;
    lineBtn.style.setProperty('--comic-line-size', `${curPx.toFixed(1)}px`);
  }
}

let _comicResizeTimer = null;
if (typeof window !== 'undefined' && !window._owsComicResizeBound) {
  window._owsComicResizeBound = true;
  window.addEventListener('resize', () => {
    clearTimeout(_comicResizeTimer);
    _comicResizeTimer = setTimeout(() => {
      const modal = document.getElementById('music-modal');
      if (modal && _npOpen && _deckViewMode === 'lyrics' && _syncedLyrics.length > 0) {
        _fitComicLineSize(modal);
      }
    }, 80);
  });
}

function _updateComicLyricStage(modal) {
  const lineBtn = modal.querySelector('#music-comic-line');
  if (!lineBtn || !_syncedLyrics || _syncedLyrics.length === 0) return;

  const isWaiting = _activeLyricIndex < 0;
  const displayIdx = isWaiting ? 0 : Math.min(_activeLyricIndex, _syncedLyrics.length - 1);
  const item = _syncedLyrics[displayIdx];
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  const rendered = _renderComicWordsHtml(item.text, displayIdx);

  lineBtn.innerHTML = rendered.html;
  lineBtn.setAttribute('data-rows', String(rendered.rowCount));
  lineBtn.dataset.time = String(item.timeSec);
  lineBtn.setAttribute('aria-label', `Putar dari baris: ${item.text}`);
  lineBtn.classList.toggle('is-waiting', isWaiting);

  const wrap = modal.querySelector('#music-synced-lyrics-container');
  if (wrap) wrap.scrollTop = 0;

  _fitComicLineSize(modal);

  if (!reducedMotion) {
    lineBtn.classList.remove('is-pop');
    void lineBtn.offsetWidth;
    lineBtn.classList.add('is-pop');
  }
}

function _syncLyricsHighlight(currentTimeSec, force = false) {
  if (!_syncedLyrics || _syncedLyrics.length === 0) return;
  const adjustedTime = (Number(currentTimeSec) || 0) + _lyricsOffsetSec;
  let newIdx = -1;
  for (let i = 0; i < _syncedLyrics.length; i++) {
    if (adjustedTime >= _syncedLyrics[i].timeSec) {
      newIdx = i;
    } else {
      break;
    }
  }

  if (newIdx !== _activeLyricIndex || force) {
    _activeLyricIndex = newIdx;
    const modal = document.getElementById('music-modal');
    if (modal) {
      _updateComicLyricStage(modal);
      const scrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
      const lyricLines = modal.querySelectorAll('.music-lyric-line');
      lyricLines.forEach((el, idx) => {
        if (idx === _activeLyricIndex) {
          el.classList.add('active');
          el.scrollIntoView({ behavior: scrollBehavior, block: 'center' });
        } else {
          el.classList.remove('active');
        }
      });
    }

    // Sync active lyric highlight in Home dashboard widget (without scrolling the outer page)
    const homeLyrics = document.getElementById('home-music-lyrics');
    if (homeLyrics) {
      const homeLines = homeLyrics.querySelectorAll('.home-lyric-line');
      let targetActiveEl = null;
      homeLines.forEach((el, idx) => {
        if (idx === _activeLyricIndex) {
          el.classList.add('active');
          targetActiveEl = el;
        } else {
          el.classList.remove('active');
        }
      });
      if (targetActiveEl) {
        const cRect = homeLyrics.getBoundingClientRect();
        const eRect = targetActiveEl.getBoundingClientRect();
        const relTop = eRect.top - cRect.top + homeLyrics.scrollTop;
        const targetTop = relTop - (homeLyrics.clientHeight / 2) + (targetActiveEl.clientHeight / 2);
        homeLyrics.scrollTo({
          top: Math.max(0, targetTop),
          behavior: 'smooth'
        });
      }
    }
  }
}

// --- Data Fetching ---
async function _loadHomeFeed() {
  if (_isFetchingHome || _hasFetchedHome) return;
  _isFetchingHome = true;
  _renderActiveView();
  try {
    const res = await fetch('/api/music/home?limit=6', { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.success && Array.isArray(data.sections)) {
      _homeSections = data.sections;
      _homeTracks = [];
      data.sections.forEach(sec => {
        (sec.contents || []).forEach(item => {
          if (item && item.videoId && !_homeTracks.some(t => t.videoId === item.videoId)) {
            _homeTracks.push(item);
          }
        });
      });
    }
  } catch (e) {
    console.error('Error fetching home feed:', e);
  } finally {
    _isFetchingHome = false;
    _hasFetchedHome = true;
    _renderActiveView();
  }
}

function _findDefaultChillMood(categories) {
  if (!categories || typeof categories !== 'object') return null;
  let fallback = null;
  let fuzzy = null;
  for (const [, items] of Object.entries(categories)) {
    if (!Array.isArray(items)) continue;
    for (const it of items) {
      if (!it || !it.params) continue;
      if (!fallback) fallback = { params: it.params, title: it.title || 'Explore' };
      const t = String(it.title || '').trim();
      if (/^chill$/i.test(t)) return { params: it.params, title: t };
      if (!fuzzy && /chill/i.test(t)) fuzzy = { params: it.params, title: t };
    }
  }
  return fuzzy || fallback;
}

function _openDefaultExploreChill(pushHistory = true) {
  _exploreViewMode = 'browse';
  _npOpen = false;
  if (_exploreCategories) {
    const def = _findDefaultChillMood(_exploreCategories);
    if (def) {
      _selectedMoodParams = def.params;
      _selectedMoodTitle = def.title;
      _selectMoodCategory(def.params, def.title, pushHistory);
      return;
    }
  }
  _selectedPlaylist = null;
  _navigateTo('explore', pushHistory);
}

async function _loadExploreCategories() {
  if (_isFetchingExplore || _exploreCategories) return;
  _isFetchingExplore = true;
  try {
    const res = await fetch('/api/music/explore', { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.success && data.categories) {
      _exploreCategories = data.categories;
    }
  } catch (e) {
    console.warn('Error fetching explore categories:', e);
  } finally {
    _isFetchingExplore = false;
    if (_activeTab === 'explore' && _exploreViewMode === 'browse' && !_selectedPlaylist && _exploreCategories) {
      const def = _findDefaultChillMood(_exploreCategories);
      if (def) {
        _selectMoodCategory(def.params, def.title, false);
        return;
      }
    }
    if (_activeTab === 'explore') _renderActiveView();
  }
}

async function _selectMoodCategory(params, title, pushHistory = true) {
  if (!params) return;
  _exploreViewMode = 'browse';
  _selectedMoodParams = params;
  _selectedMoodTitle = title || 'Mood';
  _isLoadingPlaylist = true;
  _selectedPlaylist = { id: `mood:${params}`, title: _selectedMoodTitle, description: 'YouTube Music', thumbnail: '', tracks: [], cards: [] };
  _navigateTo('explore', pushHistory);
  try {
    const res = await fetch(`/api/music/mood/${encodeURIComponent(params)}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.success && Array.isArray(data.playlists) && data.playlists.length > 0) {
      const first = data.playlists[0];
      _selectedPlaylist = {
        id: `mood:${params}`,
        title: _selectedMoodTitle,
        description: `${data.playlists.length} playlists`,
        thumbnail: first.thumbnail || '',
        tracks: [],
        cards: data.playlists,
      };
    }
  } catch (e) {
    console.warn('Error loading mood playlists:', e);
  } finally {
    _isLoadingPlaylist = false;
    if (_activeTab === 'explore') _renderActiveView();
  }
}

function _navigateTo(tab, pushHistory = true) {
  let target = tab || 'play';
  if (target === 'search' || target === 'explore:search') {
    _activeTab = 'explore';
    _exploreViewMode = 'search';
    target = 'explore:search';
  } else {
    _activeTab = target;
    if (_activeTab === 'explore') {
      _exploreViewMode = 'browse';
    }
  }
  _npOpen = false;
  if (pushHistory && _navHistory[_navIndex] !== target) {
    _navHistory = _navHistory.slice(0, _navIndex + 1);
    _navHistory.push(target);
    _navIndex = _navHistory.length - 1;
  }
  _updateNavTabStyles();
  if (_activeTab === 'play') _loadHomeFeed();
  if (_activeTab === 'explore' && _exploreViewMode === 'browse') {
    if (!_exploreCategories) {
      _loadExploreCategories();
    } else if (!_selectedPlaylist) {
      const def = _findDefaultChillMood(_exploreCategories);
      if (def) {
        _selectMoodCategory(def.params, def.title, false);
        return;
      }
    }
  }
  _renderActiveView();
  _renderNowPlayingDeck();
}

function _navBack() {
  if (_npOpen) {
    _npOpen = false;
    _renderNowPlayingDeck();
    return;
  }
  if (_navIndex > 0) {
    _navIndex -= 1;
    _navigateTo(_navHistory[_navIndex], false);
  }
}

function _navForward() {
  if (_navIndex + 1 < _navHistory.length) {
    _navIndex += 1;
    _navigateTo(_navHistory[_navIndex], false);
  }
}

function _refreshCurrentView() {
  if (_activeTab === 'play') {
    _hasFetchedHome = false;
    _homeSections = [];
    _loadHomeFeed();
  } else if (_activeTab === 'explore') {
    if (_exploreViewMode === 'search') {
      if (_searchQuery) _performSearch();
    } else if (_selectedPlaylist && _selectedPlaylist.id && !_selectedPlaylist.id.startsWith('mood:')) {
      _selectAndExplorePlaylist(_selectedPlaylist.id, _selectedPlaylist.title, _selectedPlaylist.thumbnail);
    } else if (_selectedMoodParams) {
      _selectMoodCategory(_selectedMoodParams, _selectedMoodTitle, false);
    } else {
      _exploreCategories = null;
      _loadExploreCategories();
    }
  } else if (_activeTab === 'library') {
    _loadPlaylist().then(() => { _renderSidebarPlaylists(); _renderActiveView(); }).catch(() => {});
  }
}

async function _createNewPlaylistPrompt() {
  const name = window.uiModule?.styledPrompt
    ? await window.uiModule.styledPrompt('Playlist name:', { title: 'New Playlist' })
    : prompt('Playlist name:');
  if (name && name.trim()) {
    const id = 'pl-' + Date.now();
    const newPl = { id, name: name.trim(), tracks: [] };
    _playlists.push(newPl);
    _activePlaylistId = id;
    _playlist = newPl.tracks;
    _savePlaylist();
    _renderSidebarPlaylists();
    _navigateTo('library');
  }
}

async function _selectAndExplorePlaylist(playlistId, titleHint = '', thumbHint = '') {
  if (!playlistId) return;

  _selectedPlaylist = {
    id: playlistId,
    title: titleHint || 'Loading Playlist...',
    description: '',
    thumbnail: thumbHint || '',
    tracks: []
  };
  _isLoadingPlaylist = true;
  _navigateTo('explore');

  try {
    const res = await fetch(`/api/music/playlist/${encodeURIComponent(playlistId)}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.success) {
      _selectedPlaylist = {
        id: playlistId,
        title: data.title || titleHint || 'Playlist',
        description: data.description || '',
        thumbnail: thumbHint || (data.tracks && data.tracks[0] ? data.tracks[0].thumbnail : ''),
        tracks: data.tracks || []
      };
      _saveExploredPlaylist();
    }
  } catch (e) {
    console.error('Error fetching playlist tracks:', e);
  } finally {
    _isLoadingPlaylist = false;
    _renderActiveView();
  }
}

async function _loadSearchSuggestions(q) {
  if (!q || q.length < 2) {
    _searchSuggestions = [];
    _renderSuggestionsDropdown();
    return;
  }
  try {
    const res = await fetch(`/api/music/suggestions?q=${encodeURIComponent(q)}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.success) {
      _searchSuggestions = data.suggestions || [];
      _renderSuggestionsDropdown();
    }
  } catch (e) {
    console.error(e);
  }
}

async function _performSearch() {
  if (!_searchQuery) return;
  _searchResults = [];
  _searchSuggestions = [];
  _renderSuggestionsDropdown();
  _renderActiveView();

  try {
    const res = await fetch(`/api/music/search?q=${encodeURIComponent(_searchQuery)}&filter=${_searchFilter}`, { credentials: 'same-origin' });
    const data = await res.json();
    if (data && data.success) {
      _searchResults = data.results || [];
    }
  } catch (e) {
    console.error(e);
  }
  _renderActiveView();
}

function _isTrackSaved(videoId) {
  if (!videoId) return false;
  return _playlists.some(pl => pl.tracks && pl.tracks.some(t => t.videoId === videoId));
}

function _toggleTrackSaved(track) {
  if (!track || !track.videoId) return;
  const activePl = _playlists.find(x => x.id === _activePlaylistId) || _playlists[0];
  if (!activePl) return;

  const idx = activePl.tracks.findIndex(x => x.videoId === track.videoId);
  if (idx >= 0) {
    activePl.tracks.splice(idx, 1);
    _savePlaylist();
    if (window.uiModule?.showToast) window.uiModule.showToast('Removed from Library', 'info');
  } else {
    const uniqueId = Date.now().toString() + '-' + Math.random().toString(36).substr(2, 5);
    activePl.tracks.push({
      id: uniqueId,
      videoId: track.videoId,
      url: track.url || `https://www.youtube.com/watch?v=${track.videoId}`,
      title: track.title || 'Unknown Title',
      artist: track.artist || '',
      thumbnail: track.thumbnail || `https://img.youtube.com/vi/${track.videoId}/mqdefault.jpg`
    });
    _savePlaylist();
    if (window.uiModule?.showToast) window.uiModule.showToast(`Saved to Library: ${track.title || 'Track'}`, 'success');
  }
  _renderNowPlayingDeck();
  _renderSidebarPlaylists();
  if (_activeTab === 'library') _renderActiveView();
}

function _addTrackToPlaylist(track) {
  const activePl = _playlists.find(x => x.id === _activePlaylistId);
  if (!activePl) return;

  const exists = activePl.tracks.some(x => x.videoId === track.videoId);
  if (exists) {
    if (window.uiModule?.showToast) window.uiModule.showToast('Song is already in your playlist');
    return;
  }

  const uniqueId = Date.now().toString() + '-' + Math.random().toString(36).substr(2, 5);
  activePl.tracks.push({
    id: uniqueId,
    videoId: track.videoId,
    url: track.url || `https://www.youtube.com/watch?v=${track.videoId}`,
    title: track.artist ? `${track.title} - ${track.artist}` : track.title,
    artist: track.artist || ''
  });
  _savePlaylist();
  _renderSidebarPlaylists();
  if (window.uiModule?.showToast) window.uiModule.showToast(`Added: ${track.title}`);
}

function _ensureMusicContainer() {
  let container = document.getElementById('music-container');
  if (!container) {
    container = document.createElement('main');
    container.id = 'music-container';
    container.className = 'music-container hidden';
    container.setAttribute('aria-label', 'Music Player');
    const ws = document.getElementById('app-workspace') || document.body;
    ws.appendChild(container);
  }
  return container;
}

// --- UI Construction (ytm-rs / Aeri Shell, No Login) ---
function _renderSidebarPlaylists() {
  const list = document.getElementById('aeri-sidebar-playlists');
  if (!list) return;
  if (!_playlists || _playlists.length === 0) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = _playlists.map(pl => {
    const count = pl.tracks ? pl.tracks.length : 0;
    const first = pl.tracks && pl.tracks[0];
    const thumb = first ? (first.thumbnail || `https://img.youtube.com/vi/${first.videoId}/default.jpg`) : '';
    const active = (_activeTab === 'library' && pl.id === _activePlaylistId) ? 'active' : '';
    return `
      <div class="aeri-sidebar-pl-item ${active}" role="button" tabindex="0" data-pl-id="${_escapeHtml(pl.id)}" title="${_escapeHtml(pl.name)}" aria-label="Open playlist ${_escapeHtml(pl.name)}">
        <div class="aeri-sidebar-pl-thumb-wrap">
          ${thumb
            ? `<img src="${thumb}" class="aeri-sidebar-pl-thumb" width="38" height="38" alt="">`
            : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>`}
          ${count > 0 ? `
            <button type="button" class="aeri-sidebar-pl-play" data-play-pl-id="${_escapeHtml(pl.id)}" title="Play ${_escapeHtml(pl.name)}" aria-label="Play ${_escapeHtml(pl.name)}">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            </button>
          ` : ''}
        </div>
        <div class="aeri-sidebar-pl-meta">
          <div class="aeri-sidebar-pl-name">${_escapeHtml(pl.name)}</div>
          <div class="aeri-sidebar-pl-count">${count} ${count === 1 ? 'song' : 'songs'}</div>
        </div>
      </div>
    `;
  }).join('');

  list.querySelectorAll('.aeri-sidebar-pl-item').forEach(el => {
    el.addEventListener('click', (e) => {
      const playBtn = e.target.closest('.aeri-sidebar-pl-play');
      const pid = el.dataset.plId;
      const found = _playlists.find(x => x.id === pid);
      if (!found) return;
      _activePlaylistId = found.id;
      _playlist = found.tracks || [];
      _savePlaylist();
      if (playBtn && _playlist.length > 0) {
        e.stopPropagation();
        _playVideo(_playlist[0].videoId, 'local', _playlist[0]);
        _renderSidebarPlaylists();
        return;
      }
      _navigateTo('library');
      _renderSidebarPlaylists();
    });
  });
}

function _buildModal() {
  const container = _ensureMusicContainer();
  const modal = document.createElement('div');
  modal.id = 'music-modal';
  modal.className = 'music-view-docked';

  modal.innerHTML = `
    <div class="aeri-shell sidebar-collapsed" id="aeri-shell" role="region" aria-label="Music Player">

      <!-- Left Icon-Only Sidebar (no toggle, no sign-in UI) -->
      <aside class="aeri-sidebar" aria-label="Music Sidebar">
        <div class="aeri-brand-row">
          <button type="button" class="aeri-brand-link" id="aeri-brand-home" title="Music Home" aria-label="Music Home">
            <span class="aeri-brand-badge" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>
            </span>
            <span class="aeri-brand-title">Music</span>
          </button>
        </div>

        <nav class="aeri-nav-list" id="music-top-nav" aria-label="Music Navigation">
          <button type="button" class="music-tab-btn active" id="nav-play" data-tab="play" title="Home">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
            <span>Home</span>
          </button>
          <button type="button" class="music-tab-btn" id="nav-explore" data-tab="explore" title="Explore">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
            <span>Explore</span>
          </button>
          <button type="button" class="music-tab-btn" id="nav-library" data-tab="library" title="Library">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>
            <span>Library</span>
          </button>
        </nav>

        <div class="aeri-sidebar-divider"></div>

        <div class="aeri-sidebar-pl-head">
          <span class="aeri-sidebar-pl-label">Playlists</span>
          <button type="button" class="aeri-plus-btn" id="aeri-new-playlist-btn" title="New playlist" aria-label="New playlist">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
        </div>
        <div class="aeri-sidebar-playlists" id="aeri-sidebar-playlists"></div>
      </aside>

      <!-- Right Main Workspace: Top Chrome + Stage / Queue / Now Playing Overlay + Floating Player Bar -->
      <div class="aeri-main-col">
        <header class="aeri-topbar">
          <div class="aeri-nav-arrows">
            <button type="button" class="aeri-icon-btn" id="aeri-back-btn" title="Back" aria-label="Back" disabled>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
            </button>
            <button type="button" class="aeri-icon-btn" id="aeri-fwd-btn" title="Forward" aria-label="Forward" disabled>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
            <button type="button" class="aeri-icon-btn" id="aeri-refresh-btn" title="Refresh (F5)" aria-label="Refresh">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
            </button>
          </div>

          <div class="aeri-search-wrap music-search-container">
            <div class="aeri-search-box">
              <svg class="aeri-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input type="text" id="aeri-topbar-search" class="music-input aeri-search-input" aria-label="Search songs, albums, playlists" placeholder="Search songs, albums, playlists..." value="${_escapeHtml(_searchQuery)}" autocomplete="off" spellcheck="false">
              <button type="button" id="aeri-search-clear" class="aeri-search-clear" style="display:${_searchQuery ? 'inline-flex' : 'none'};" title="Clear" aria-label="Clear search">✕</button>
            </div>
            <div id="music-suggestions-list" class="music-suggestions-list"></div>
          </div>

          <div class="aeri-topbar-spacer"></div>
        </header>

        <div class="aeri-stage-row">
          <div class="music-active-view" id="music-active-view"></div>
          <aside class="aeri-queue-drawer ${_queueDrawerOpen ? 'open' : ''}" id="aeri-queue-drawer" aria-label="Up Next Queue"></aside>
          <div class="aeri-np-overlay ${_npOpen ? 'open' : ''}" id="aeri-nowplaying-overlay" aria-label="Now Playing"></div>
        </div>

        <footer class="aeri-player-bar" id="music-right-deck" aria-label="Player Controls"></footer>
      </div>

    </div>
  `;

  container.innerHTML = '';
  container.appendChild(modal);

  new MutationObserver(() => {
    if (modal.classList.contains('hidden')) {
      _open = false;
    }
  }).observe(modal, { attributes: true, attributeFilter: ['class'] });

  modal.querySelector('#aeri-brand-home')?.addEventListener('click', () => _navigateTo('play'));
  modal.querySelector('#aeri-new-playlist-btn')?.addEventListener('click', _createNewPlaylistPrompt);

  // Topbar arrows & search box
  modal.querySelector('#aeri-back-btn')?.addEventListener('click', _navBack);
  modal.querySelector('#aeri-fwd-btn')?.addEventListener('click', _navForward);
  modal.querySelector('#aeri-refresh-btn')?.addEventListener('click', _refreshCurrentView);

  const topSearch = modal.querySelector('#aeri-topbar-search');
  const topClear = modal.querySelector('#aeri-search-clear');
  if (topSearch) {
    topSearch.addEventListener('input', (e) => {
      _searchQuery = e.target.value.trim();
      if (topClear) topClear.style.display = _searchQuery ? 'inline-flex' : 'none';
      clearTimeout(_searchDebounceTimer);
      _searchDebounceTimer = setTimeout(() => _loadSearchSuggestions(_searchQuery), 260);
    });
    topSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        _searchQuery = (topSearch.value || '').trim();
        _npOpen = false;
        _exploreViewMode = 'search';
        _navigateTo('explore:search');
        _performSearch();
      } else if (e.key === 'Escape') {
        _searchSuggestions = [];
        _renderSuggestionsDropdown();
      }
    });
  }
  if (topClear) {
    topClear.addEventListener('click', () => {
      _searchQuery = '';
      if (topSearch) { topSearch.value = ''; topSearch.focus(); }
      topClear.style.display = 'none';
      _searchSuggestions = [];
      _searchResults = [];
      _renderSuggestionsDropdown();
      if (_activeTab === 'explore' && _exploreViewMode === 'search') _renderActiveView();
    });
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.aeri-search-wrap')) {
      const dd = modal.querySelector('#music-suggestions-list');
      if (dd) dd.style.display = 'none';
    }
  });

  // Sidebar navigation listeners
  modal.querySelectorAll('#music-top-nav .music-tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (!tab) return;
      if (tab === 'explore') {
        _openDefaultExploreChill(true);
        return;
      }
      if (_activeTab === tab && !_npOpen) {
        _refreshCurrentView();
        return;
      }
      _navigateTo(tab);
    });
  });

  // Delegated keyboard activation for [role="button"] cards, rows, and lyrics lines
  modal.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.code !== 'Space') return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.getAttribute('role') !== 'button') return;
    if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName)) return;
    e.preventDefault();
    target.click();
  });

  // Keyboard shortcuts when Music view is active
  window.addEventListener('keydown', (e) => {
    if (!document.body.classList.contains('music-active')) return;
    if (e.key === 'Escape' && _npOpen) {
      _npOpen = false;
      _renderNowPlayingDeck();
      return;
    }

    const activeEl = document.activeElement;
    const tag = activeEl ? activeEl.tagName : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || activeEl?.isContentEditable) {
      return;
    }

    if (e.code === 'Space') {
      if (tag === 'BUTTON' || activeEl?.getAttribute('role') === 'button') return;
      e.preventDefault();
      _togglePlayPause();
    } else if (e.code === 'ArrowRight' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      _playNext(false);
    } else if (e.code === 'ArrowLeft' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      _playPrevious();
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      _toggleMute();
    }
  });

  _renderSidebarPlaylists();
  return modal;
}

function _updateNavTabStyles() {
  const modal = document.getElementById('music-modal');
  if (!modal) return;
  modal.querySelectorAll('#music-top-nav .music-tab-btn').forEach(el => {
    el.classList.toggle('active', el.dataset.tab === _activeTab);
  });
  const backBtn = modal.querySelector('#aeri-back-btn');
  const fwdBtn = modal.querySelector('#aeri-fwd-btn');
  if (backBtn) backBtn.disabled = (!_npOpen && _navIndex <= 0);
  if (fwdBtn) fwdBtn.disabled = (_navIndex + 1 >= _navHistory.length);
  _renderSidebarPlaylists();
  _updateAllPlayPauseIcons();
}

function _updateAllPlayPauseIcons() {
  const modal = document.getElementById('music-modal');

  if (modal) {
    const plPlayIcon = modal.querySelector('#pl-icon-play');
    const plPauseIcon = modal.querySelector('#pl-icon-pause');
    if (plPlayIcon && plPauseIcon) {
      plPlayIcon.style.display = _isPlaying ? 'none' : 'block';
      plPauseIcon.style.display = _isPlaying ? 'block' : 'none';
    }
  }

  _updateSidebarUI();
  _syncMusicDockChip();

  const topbarMusicBtn = document.getElementById('topbar-music-btn');
  if (topbarMusicBtn) {
    topbarMusicBtn.classList.toggle('mini-playing', !!_isPlaying);
  }

  try {
    window.dispatchEvent(new CustomEvent('odysseus:music-state', {
      detail: {
        isPlaying: _isPlaying,
        track: _getActiveTrack(),
        activeVideoId: _activeVideoId
      }
    }));
  } catch (_) {}
}

function _syncMusicDockChip() {
  const chip = document.querySelector('.minimized-dock-chip[data-modal-id="music-modal"]');
  if (!chip) return;
  const activeTrack = _getActiveTrack();
  if (_isPlaying && activeTrack) {
    chip.classList.add('music-chip-playing');
    const labelEl = chip.querySelector('.minimized-dock-label');
    if (labelEl) {
      const title = activeTrack.title || 'Music';
      labelEl.textContent = title.length > 18 ? title.slice(0, 16) + '…' : title;
    }
    chip.title = `Now Playing: ${activeTrack.title || 'Music'} - Click to restore`;
  } else {
    chip.classList.remove('music-chip-playing');
    const labelEl = chip.querySelector('.minimized-dock-label');
    if (labelEl) labelEl.textContent = 'Music';
    chip.title = 'Restore Music';
  }
}

window.addEventListener('odysseus:dock-rendered', () => {
  _syncMusicDockChip();
});

function _renderSuggestionsDropdown() {
  const modal = document.getElementById('music-modal');
  if (!modal) return;
  const list = modal.querySelector('#music-suggestions-list');
  if (!list) return;

  if (_searchSuggestions.length === 0) {
    list.style.display = 'none';
    list.innerHTML = '';
    return;
  }

  list.style.display = 'block';
  list.innerHTML = '';
  _searchSuggestions.forEach(sug => {
    const item = document.createElement('div');
    item.className = 'music-suggestion-item';
    item.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="opacity:0.55;flex-shrink:0;"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg><span>${_escapeHtml(sug)}</span>`;
    item.addEventListener('click', () => {
      _searchQuery = sug;
      const topInput = modal.querySelector('#aeri-topbar-search');
      if (topInput) topInput.value = sug;
      const topClear = modal.querySelector('#aeri-search-clear');
      if (topClear) topClear.style.display = 'inline-flex';
      _searchSuggestions = [];
      list.style.display = 'none';
      _exploreViewMode = 'search';
      _navigateTo('explore:search');
      _performSearch();
    });
    list.appendChild(item);
  });
}

// --- Active View Router ---
function _renderActiveView() {
  const modal = document.getElementById('music-modal');
  if (!modal) return;
  const viewArea = modal.querySelector('#music-active-view');
  if (!viewArea) return;

  if (_activeTab === 'play' || _activeTab === 'listen_now') {
    _renderPlayView(viewArea);
  } else if (_activeTab === 'explore' || _activeTab === 'search') {
    if (_exploreViewMode === 'search' || _activeTab === 'search') {
      _renderSearchView(viewArea);
    } else {
      _renderExploreView(viewArea);
    }
  } else if (_activeTab === 'library') {
    _renderLibraryView(viewArea);
  }
}

// 1. Home View (ytm-rs Home: Listen Again + Quick Picks Rows + Album/Playlist Cards)
function _renderPlayView(container) {
  if (!_hasFetchedHome && !_isFetchingHome && _homeSections.length === 0) {
    _loadHomeFeed();
  }

  let html = '';

  if (_recentTracks.length > 0) {
    html += `<div class="music-section-title"><span>Listen again</span></div>`;
    html += `<div class="music-grid-2col">`;
    _recentTracks.slice(0, 8).forEach(item => {
      const thumb = item.thumbnail || `https://img.youtube.com/vi/${item.videoId}/mqdefault.jpg`;
      const isCurr = item.videoId === _activeVideoId;
      html += `
        <div class="music-pick-card recent-track-card ${isCurr ? 'active' : ''}" role="button" tabindex="0" data-video-id="${item.videoId}" aria-label="Play ${_escapeHtml(item.title)}">
          <div class="music-pick-thumb-wrap">
            <img src="${thumb}" class="music-pick-thumb" width="46" height="46" alt="">
          </div>
          <div class="music-pick-meta">
            <div class="music-pick-title">${_escapeHtml(item.title)}</div>
            <div class="music-pick-sub">${_escapeHtml(item.artist || 'YouTube Music')}</div>
          </div>
          <button type="button" class="music-ctrl-btn add-play-btn" data-video-id="${item.videoId}" data-title="${_escapeHtml(item.title)}" data-artist="${_escapeHtml(item.artist || 'YouTube Music')}" title="Save to Library" aria-label="Save ${_escapeHtml(item.title)} to Library">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          </button>
        </div>
      `;
    });
    html += `</div>`;
  }

  if (_isFetchingHome && _homeSections.length === 0) {
    html += `
      <div class="music-list-empty">
        <div>Loading your music feed...</div>
      </div>
    `;
  }

  if (_homeSections.length > 0) {
    _homeSections.forEach((sec) => {
      if (!sec.contents || sec.contents.length === 0) return;
      const items = sec.contents.slice(0, 10);
      const isCardShelf = items.filter(x => !x.videoId && x.browseId).length > items.length / 2;

      html += `<div class="music-section-title"><span>${_escapeHtml(sec.title)}</span></div>`;
      if (isCardShelf) {
        html += `<div class="aeri-card-shelf">`;
        items.forEach(item => {
          const thumb = item.thumbnail || (item.videoId ? `https://img.youtube.com/vi/${item.videoId}/hqdefault.jpg` : '');
          html += `
            <div class="aeri-card" role="button" tabindex="0" data-video-id="${item.videoId || ''}" data-browse-id="${item.browseId || ''}" aria-label="Open ${_escapeHtml(item.title)}">
              <div class="aeri-card-art-wrap">
                ${thumb ? `<img src="${thumb}" class="aeri-card-art" width="180" height="180" alt="">` : ''}
                <button type="button" class="aeri-card-play" aria-label="Play ${_escapeHtml(item.title)}">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                </button>
              </div>
              <div class="aeri-card-title">${_escapeHtml(item.title)}</div>
              <div class="aeri-card-sub">${_escapeHtml(item.artist || 'YouTube Music')}</div>
            </div>
          `;
        });
        html += `</div>`;
      } else {
        html += `<div class="music-grid-2col">`;
        items.slice(0, 9).forEach(item => {
          const thumb = item.thumbnail || (item.videoId ? `https://img.youtube.com/vi/${item.videoId}/mqdefault.jpg` : '');
          const isCurr = item.videoId && item.videoId === _activeVideoId;
          html += `
            <div class="music-pick-card ${isCurr ? 'active' : ''}" role="button" tabindex="0" data-video-id="${item.videoId || ''}" data-browse-id="${item.browseId || ''}" aria-label="Play ${_escapeHtml(item.title)}">
              <div class="music-pick-thumb-wrap">
                ${thumb ? `<img src="${thumb}" class="music-pick-thumb" width="46" height="46" alt="">` : ''}
              </div>
              <div class="music-pick-meta">
                <div class="music-pick-title">${_escapeHtml(item.title)}</div>
                <div class="music-pick-sub">${_escapeHtml(item.artist || 'YouTube Music')}</div>
              </div>
              ${item.videoId ? `
                <button type="button" class="music-ctrl-btn add-play-btn" data-video-id="${item.videoId}" data-title="${_escapeHtml(item.title)}" data-artist="${_escapeHtml(item.artist || 'YouTube Music')}" title="Save to Library" aria-label="Save ${_escapeHtml(item.title)} to Library">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                </button>
              ` : ''}
            </div>
          `;
        });
        html += `</div>`;
      }
    });
  } else if (!_isFetchingHome) {
    html += `
      <div class="music-list-empty">
        <div style="margin-bottom: 12px;">No feed content available.</div>
        <button id="retry-play-feed-btn" class="music-chip active">Try again</button>
      </div>
    `;
  }

  container.innerHTML = html;

  container.querySelector('#retry-play-feed-btn')?.addEventListener('click', () => {
    _hasFetchedHome = false;
    _homeSections = [];
    _loadHomeFeed();
  });

  const bindItemClick = (el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('.add-play-btn')) return;
      const vid = el.dataset.videoId;
      const browseId = el.dataset.browseId;
      const title = (el.querySelector('.music-pick-title, .aeri-card-title')?.textContent || '').trim();
      const artist = (el.querySelector('.music-pick-sub, .aeri-card-sub')?.textContent || '').trim();
      const thumb = el.querySelector('img')?.src || '';
      if (vid) {
        _playWithGenreRadio(vid, { videoId: vid, title, artist, thumbnail: thumb });
      } else if (browseId) {
        _selectAndExplorePlaylist(browseId, title || 'Playlist', thumb);
      }
    });
  };

  container.querySelectorAll('.recent-track-card, .music-pick-card:not(.recent-track-card), .aeri-card').forEach(bindItemClick);

  container.querySelectorAll('.add-play-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      _addTrackToPlaylist({ videoId: btn.dataset.videoId, title: btn.dataset.title, artist: btn.dataset.artist });
      _renderSidebarPlaylists();
    });
  });
}

// 2. Explore View (Genre Dropdown defaulting to Chill + Selected Playlist Hero)
function _renderExploreView(container) {
  if (!_exploreCategories && !_isFetchingExplore) {
    _loadExploreCategories();
  }

  // Case A: Opened a specific playlist/album (shows hero + tracks)
  if (_selectedPlaylist && !String(_selectedPlaylist.id || '').startsWith('mood:')) {
    if (_isLoadingPlaylist) {
      const plTitle = _selectedPlaylist.title || 'Playlist';
      container.innerHTML = `
        <div class="music-list-empty">
          <div style="font-size: 16px; font-weight: 700; color: var(--aeri-text); margin-bottom: 6px;">${_escapeHtml(plTitle)}</div>
          <div>Loading tracks...</div>
        </div>
      `;
      return;
    }

    const pl = _selectedPlaylist;
    const plTracks = Array.isArray(pl.tracks) ? pl.tracks : [];
    const trackCount = plTracks.length;
    const thumbUrl = pl.thumbnail || (plTracks[0] ? plTracks[0].thumbnail : '');

    let html = `
      <div class="aeri-hero-banner">
        ${thumbUrl ? `<img src="${thumbUrl}" class="aeri-hero-cover" width="132" height="132" alt="">` : ''}
        <div class="aeri-hero-meta">
          <div class="aeri-hero-kicker">Playlist • ${trackCount} ${trackCount === 1 ? 'song' : 'songs'}</div>
          <div class="aeri-hero-title" title="${_escapeHtml(pl.title)}">${_escapeHtml(pl.title)}</div>
          ${pl.description ? `<div class="aeri-hero-sub">${_escapeHtml(pl.description)}</div>` : '<div class="aeri-hero-sub"></div>'}
          <div class="aeri-hero-actions">
            ${trackCount > 0 ? `
              <button type="button" id="explore-play-all-btn" class="music-chip active">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>
                <span>Play</span>
              </button>
              <button type="button" id="explore-import-pl-btn" class="music-chip">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                <span>Save to Library</span>
              </button>
            ` : ''}
            <button type="button" id="explore-clear-pl-btn" class="music-chip">Back to ${_escapeHtml(_selectedMoodTitle || 'Genres')}</button>
          </div>
        </div>
      </div>
    `;

    if (trackCount === 0) {
      html += `<div class="music-list-empty">No playable tracks were found in this playlist. Try another playlist or genre.</div>`;
    } else {
      plTracks.forEach((track, idx) => {
        const isActive = track.videoId === _activeVideoId;
        const trackThumb = track.thumbnail || `https://img.youtube.com/vi/${track.videoId}/mqdefault.jpg`;
        html += `
          <div class="music-track-row ${isActive ? 'active' : ''}" role="button" tabindex="0" data-video-id="${track.videoId}" aria-label="Play ${_escapeHtml(track.title)}">
            <div class="aeri-row-num">${isActive ? '▶' : (idx + 1)}</div>
            <img src="${trackThumb}" class="music-track-thumb" width="40" height="40" alt="">
            <div class="music-track-info">
              <div class="music-track-title">${_escapeHtml(track.title)}</div>
              <div class="music-track-artist">${_escapeHtml(track.artist || 'YouTube Music')}</div>
            </div>
            <div class="aeri-row-dur">${track.duration || ''}</div>
            <button type="button" class="music-ctrl-btn add-btn" data-video-id="${track.videoId}" data-title="${_escapeHtml(track.title)}" data-artist="${_escapeHtml(track.artist || 'YouTube Music')}" title="Save to Library" aria-label="Save ${_escapeHtml(track.title)} to Library">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            </button>
          </div>
        `;
      });
    }

    container.innerHTML = html;

    container.querySelector('#explore-play-all-btn')?.addEventListener('click', () => {
      if (plTracks.length > 0) {
        _playVideo(plTracks[0].videoId, 'explore', plTracks[0]);
      }
    });

    container.querySelector('#explore-clear-pl-btn')?.addEventListener('click', () => {
      if (_selectedMoodParams) {
        _selectMoodCategory(_selectedMoodParams, _selectedMoodTitle, false);
      } else {
        _openDefaultExploreChill(false);
      }
    });

    container.querySelector('#explore-import-pl-btn')?.addEventListener('click', () => {
      const newPlId = 'pl_' + Date.now();
      const newPl = {
        id: newPlId,
        name: pl.title || 'Saved Playlist',
        tracks: [...plTracks]
      };
      _playlists.push(newPl);
      _activePlaylistId = newPlId;
      _savePlaylist();
      _renderSidebarPlaylists();
      if (window.uiModule?.showToast) {
        window.uiModule.showToast(`Playlist "${pl.title}" saved to your Library!`, 'success');
      }
    });

    container.querySelectorAll('.music-track-row').forEach(row => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('.add-btn')) return;
        const vid = row.dataset.videoId;
        if (vid) {
          const title = row.querySelector('.music-track-title')?.textContent?.trim() || '';
          const artist = row.querySelector('.music-track-artist')?.textContent?.trim() || '';
          const thumb = row.querySelector('.music-track-thumb')?.src || '';
          _playWithGenreRadio(vid, { videoId: vid, title, artist, thumbnail: thumb });
        }
      });
    });

    container.querySelectorAll('.add-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        _addTrackToPlaylist({
          videoId: btn.dataset.videoId,
          title: btn.dataset.title,
          artist: btn.dataset.artist
        });
      });
    });
    return;
  }

  // Case B: Explore Genre/Mood Browser (Dropdown defaulted to Chill + Playlist Cards)
  let selectOptionsHtml = '';
  if (_exploreCategories && typeof _exploreCategories === 'object') {
    if (!_selectedMoodParams) {
      const def = _findDefaultChillMood(_exploreCategories);
      if (def) {
        _selectedMoodParams = def.params;
        _selectedMoodTitle = def.title;
      }
    }
    Object.entries(_exploreCategories).forEach(([catName, items]) => {
      if (!Array.isArray(items) || items.length === 0) return;
      selectOptionsHtml += `<optgroup label="${_escapeHtml(catName)}">`;
      items.forEach(it => {
        if (!it || !it.params) return;
        const sel = it.params === _selectedMoodParams ? 'selected' : '';
        selectOptionsHtml += `<option value="${_escapeHtml(it.params)}" ${sel}>${_escapeHtml(it.title || 'Genre')}</option>`;
      });
      selectOptionsHtml += `</optgroup>`;
    });
  }

  let bodyHtml = '';
  if (_isLoadingPlaylist || (_isFetchingExplore && !_selectedPlaylist)) {
    bodyHtml = `<div class="music-list-empty">Loading ${_escapeHtml(_selectedMoodTitle || 'Chill')} playlists...</div>`;
  } else if (_selectedPlaylist && Array.isArray(_selectedPlaylist.cards) && _selectedPlaylist.cards.length > 0) {
    bodyHtml = `
      <div class="aeri-card-shelf">
        ${_selectedPlaylist.cards.map(c => `
          <div class="aeri-card" role="button" tabindex="0" data-browse-id="${_escapeHtml(c.browseId || '')}" aria-label="Open playlist ${_escapeHtml(c.title || 'Playlist')}">
            <div class="aeri-card-art-wrap">
              ${c.thumbnail ? `<img src="${c.thumbnail}" class="aeri-card-art" width="180" height="180" alt="">` : ''}
              <button type="button" class="aeri-card-play" aria-label="Open playlist ${_escapeHtml(c.title || 'Playlist')}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>
              </button>
            </div>
            <div class="aeri-card-title">${_escapeHtml(c.title || 'Playlist')}</div>
          </div>
        `).join('')}
      </div>
    `;
  } else {
    bodyHtml = `<div class="music-list-empty">No playlists available for "${_escapeHtml(_selectedMoodTitle || 'Explore')}". Select another genre from the dropdown above.</div>`;
  }

  container.innerHTML = `
    <div class="music-view-header">
      <div class="music-view-title">
        <span>Explore</span>
      </div>
    </div>

    <div class="aeri-lib-toolbar">
      <div class="music-dropdown-wrap">
        <svg class="music-dropdown-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
        <select id="explore-genre-select" class="music-dropdown-select" aria-label="Select genre or mood">
          ${selectOptionsHtml || '<option value="">Chill (Loading genres...)</option>'}
        </select>
        <svg class="music-dropdown-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
      </div>
    </div>

    ${bodyHtml}
  `;

  const genreSelect = container.querySelector('#explore-genre-select');
  if (genreSelect) {
    genreSelect.addEventListener('change', (e) => {
      const params = e.target.value;
      const opt = e.target.selectedOptions?.[0];
      const title = opt ? opt.textContent.trim() : 'Genre';
      if (params) _selectMoodCategory(params, title, false);
    });
  }

  container.querySelectorAll('.aeri-card[data-browse-id]').forEach(card => {
    card.addEventListener('click', () => {
      const bid = card.dataset.browseId;
      if (bid) {
        _selectAndExplorePlaylist(bid, card.querySelector('.aeri-card-title')?.textContent?.trim() || 'Playlist', card.querySelector('img')?.src || '');
      }
    });
  });
}

// --- Helpers for HTML escaping & search highlighting ---
function _escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function _highlightMatch(text, query) {
  if (!text) return '';
  const escaped = _escapeHtml(text);
  if (!query || !query.trim()) return escaped;
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return escaped;
  try {
    const pattern = `(${words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`;
    const reg = new RegExp(pattern, 'gi');
    return escaped.replace(reg, '<span class="music-search-highlight">$1</span>');
  } catch (e) {
    return escaped;
  }
}

function _updateDropdownSelect(modal) {
  if (!modal) return;
  const sel = modal.querySelector('#lib-album-select');
  if (!sel) return;
  sel.innerHTML = _playlists.map(pl => `
    <option value="${pl.id}" ${pl.id === _activePlaylistId ? 'selected' : ''}>
      ${_escapeHtml(pl.name)} (${pl.tracks ? pl.tracks.length : 0} track${pl.tracks && pl.tracks.length !== 1 ? 's' : ''})
    </option>
  `).join('');
}

// 3. Library View (Aeri Library Toolbar + Saved Playlists)
function _renderLibraryView(container) {
  let activePl = _playlists.find(x => x.id === _activePlaylistId);
  if (!activePl) {
    activePl = _playlists[0] || { id: 'default', name: 'Default Playlist', tracks: [] };
    _activePlaylistId = activePl.id;
  }

  const html = `
    <div class="music-view-header">
      <div class="music-view-title">
        <span>Library</span>
      </div>
      <button type="button" id="lib-new-pl" class="music-chip active" title="Create a new playlist">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
        <span>New Playlist</span>
      </button>
    </div>

    <div class="aeri-lib-toolbar">
      <div class="music-dropdown-wrap">
        <svg class="music-dropdown-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
        <select id="lib-album-select" class="music-dropdown-select" aria-label="Select Playlist">
          ${_playlists.map(pl => `
            <option value="${pl.id}" ${pl.id === _activePlaylistId ? 'selected' : ''}>
              ${_escapeHtml(pl.name)} (${pl.tracks ? pl.tracks.length : 0})
            </option>
          `).join('')}
        </select>
        <svg class="music-dropdown-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
      </div>

      <div class="aeri-inline-find">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="color:var(--aeri-text-dim);flex-shrink:0;">
          <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <input type="text" id="lib-search-input" class="music-input aeri-search-input" aria-label="Filter saved songs" placeholder="Filter saved songs..." value="${_escapeHtml(_libSearchQuery)}" autocomplete="off" spellcheck="false">
        <button type="button" id="lib-search-clear" class="music-search-clear-btn" style="display: ${_libSearchQuery ? 'flex' : 'none'};" title="Clear filter" aria-label="Clear filter">✕</button>
      </div>
    </div>

    <div class="music-section-title" id="lib-section-header"></div>
    <div id="lib-tracks-list" class="music-library-list"></div>
  `;

  container.innerHTML = html;

  const listContainer = container.querySelector('#lib-tracks-list');
  const headerContainer = container.querySelector('#lib-section-header');
  const searchInput = container.querySelector('#lib-search-input');
  const clearBtn = container.querySelector('#lib-search-clear');
  const albumSelect = container.querySelector('#lib-album-select');
  const newPlBtn = container.querySelector('#lib-new-pl');

  function updateList() {
    _renderLibraryTrackRows(listContainer, headerContainer);
  }

  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      _libSearchQuery = e.target.value;
      if (clearBtn) clearBtn.style.display = _libSearchQuery ? 'flex' : 'none';
      updateList();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      _libSearchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      clearBtn.style.display = 'none';
      updateList();
    });
  }

  if (albumSelect) {
    albumSelect.addEventListener('change', (e) => {
      const selectedId = e.target.value;
      if (selectedId && selectedId !== _activePlaylistId) {
        _activePlaylistId = selectedId;
        const found = _playlists.find(x => x.id === _activePlaylistId);
        _playlist = found ? found.tracks : [];
        _savePlaylist();
        _renderSidebarPlaylists();
        updateList();
      }
    });
  }

  if (newPlBtn) {
    newPlBtn.addEventListener('click', _createNewPlaylistPrompt);
  }

  updateList();
}

function _renderLibraryTrackRows(listContainer, headerContainer) {
  if (!listContainer) return;
  const activePl = _playlists.find(x => x.id === _activePlaylistId) || _playlists[0] || { id: 'default', name: 'Default Playlist', tracks: [] };

  const query = _libSearchQuery.trim();
  const isSearching = query.length > 0;
  let tracks = [];

  if (isSearching) {
    const allTracks = [];
    _playlists.forEach(pl => {
      (pl.tracks || []).forEach(t => {
        allTracks.push({
          ...t,
          plId: pl.id,
          plName: pl.name
        });
      });
    });

    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    tracks = allTracks.filter(track => {
      const haystack = `${track.title || ''} ${track.artist || ''} ${track.plName || ''} ${track.videoId || ''}`.toLowerCase();
      return words.every(w => haystack.includes(w));
    });
  } else {
    tracks = (activePl.tracks || []).map(t => ({
      ...t,
      plId: activePl.id,
      plName: activePl.name
    }));
  }

  if (headerContainer) {
    let headerHtml = '';
    if (isSearching) {
      const uniquePls = new Set(tracks.map(t => t.plId)).size;
      headerHtml = `
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:280px;">Results for "${_escapeHtml(query)}"</span>
          <span style="font-size:12px;color:var(--aeri-text-dim);font-weight:500;">${tracks.length} track${tracks.length !== 1 ? 's' : ''}${uniquePls > 1 ? ` · ${uniquePls} playlists` : ''}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${tracks.length > 0 ? '<button type="button" id="lib-play-results-btn" class="music-chip active">▶ Play Filtered</button>' : ''}
        </div>
      `;
    } else {
      headerHtml = `
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:280px;">${_escapeHtml(activePl.name)}</span>
          <span style="font-size:12px;color:var(--aeri-text-dim);font-weight:500;">${activePl.tracks.length} tracks</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${activePl.tracks.length > 0 ? '<button type="button" id="lib-play-all-btn" class="music-chip active">▶ Play All</button>' : ''}
          ${activePl.id !== 'default' ? '<button type="button" id="lib-del-pl-btn" class="music-chip aeri-danger" title="Delete playlist">Delete</button>' : ''}
        </div>
      `;
    }
    headerContainer.innerHTML = headerHtml;

    headerContainer.querySelector('#lib-play-results-btn')?.addEventListener('click', () => {
      if (tracks.length > 0) {
        _playlist = tracks;
        _playVideo(tracks[0].videoId, 'local', tracks[0]);
      }
    });

    headerContainer.querySelector('#lib-play-all-btn')?.addEventListener('click', () => {
      if (activePl && activePl.tracks.length > 0) {
        _playlist = activePl.tracks;
        _playVideo(activePl.tracks[0].videoId, 'local', activePl.tracks[0]);
      }
    });

    headerContainer.querySelector('#lib-del-pl-btn')?.addEventListener('click', () => {
      if (activePl.id === 'default') return;
      if (confirm(`Delete playlist "${activePl.name}"?`)) {
        _playlists = _playlists.filter(x => x.id !== activePl.id);
        _activePlaylistId = 'default';
        _playlist = _playlists[0] ? _playlists[0].tracks : [];
        _savePlaylist();
        _renderSidebarPlaylists();
        _renderActiveView();
      }
    });
  }

  if (tracks.length === 0) {
    if (isSearching) {
      listContainer.innerHTML = `
        <div class="music-list-empty">
          <div style="font-weight:600;color:var(--aeri-text);margin-bottom:4px;">No saved tracks found</div>
          <div style="margin-bottom:14px;">Nothing in your playlists matches "<strong>${_escapeHtml(query)}</strong>".</div>
          <button type="button" id="lib-search-ytm-btn" class="music-chip active">Search YouTube Music</button>
        </div>
      `;
      listContainer.querySelector('#lib-search-ytm-btn')?.addEventListener('click', () => {
        _searchQuery = query;
        const topInput = document.getElementById('aeri-topbar-search');
        const topClear = document.getElementById('aeri-search-clear');
        if (topInput) topInput.value = query;
        if (topClear) topClear.style.display = 'inline-flex';
        _exploreViewMode = 'search';
        _navigateTo('explore:search');
        _performSearch();
      });
    } else {
      listContainer.innerHTML = '<div class="music-list-empty">This playlist is empty. Save songs from Home, Explore, or Search.</div>';
    }
    return;
  }

  let rowsHtml = '';
  tracks.forEach((track, idx) => {
    const isActiveTrack = track.videoId === _activeVideoId;
    const thumb = track.thumbnail || `https://img.youtube.com/vi/${track.videoId}/default.jpg`;
    const highlightedTitle = isSearching ? _highlightMatch(track.title, query) : _escapeHtml(track.title);

    let subHtml = '';
    if (isSearching) {
      subHtml = `
        <div style="display:flex;align-items:center;gap:6px;margin-top:2px;">
          <span class="music-track-pl-badge" title="Playlist: ${_escapeHtml(track.plName)}">${_escapeHtml(track.plName)}</span>
          ${track.artist ? `<span class="music-track-artist" style="margin:0;">${_escapeHtml(track.artist)}</span>` : ''}
        </div>
      `;
    } else {
      subHtml = `<div class="music-track-artist">${_escapeHtml(track.artist || `Track ${track.videoId}`)}</div>`;
    }

    rowsHtml += `
      <div class="music-track-row ${isActiveTrack ? 'active' : ''}" role="button" tabindex="0" data-video-id="${track.videoId}" data-pl-id="${track.plId}" aria-label="Play ${_escapeHtml(track.title || 'Track')}">
        <span class="aeri-row-num">${isActiveTrack && _isPlaying ? '▶' : idx + 1}</span>
        <img src="${thumb}" class="music-track-thumb" width="40" height="40" alt="" loading="lazy">
        <div class="music-track-info">
          <div class="music-track-title">${highlightedTitle}</div>
          ${subHtml}
        </div>
        <button type="button" class="music-ctrl-btn del-track-btn" data-id="${track.id}" data-pl-id="${track.plId}" title="Remove from ${_escapeHtml(track.plName || 'Playlist')}" aria-label="Remove ${_escapeHtml(track.title || 'Track')} from ${_escapeHtml(track.plName || 'Playlist')}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    `;
  });

  listContainer.innerHTML = rowsHtml;

  listContainer.querySelectorAll('.music-track-row').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.del-track-btn')) return;
      const targetPlId = row.dataset.plId;
      if (targetPlId && targetPlId !== _activePlaylistId) {
        _activePlaylistId = targetPlId;
        const found = _playlists.find(x => x.id === targetPlId);
        if (found) _playlist = found.tracks;
        _savePlaylist();
        _renderSidebarPlaylists();
        _updateDropdownSelect(document.getElementById('music-modal'));
      }
      const title = row.querySelector('.music-track-title')?.textContent?.trim() || '';
      const artist = row.querySelector('.music-track-artist')?.textContent?.trim() || '';
      const thumb = row.querySelector('.music-track-thumb')?.src || '';
      _playVideo(row.dataset.videoId, 'local', { videoId: row.dataset.videoId, title, artist, thumbnail: thumb });
    });
  });

  listContainer.querySelectorAll('.del-track-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetPlId = btn.dataset.plId || _activePlaylistId;
      const targetPl = _playlists.find(x => x.id === targetPlId);
      if (targetPl) {
        targetPl.tracks = targetPl.tracks.filter(x => x.id !== btn.dataset.id);
        if (targetPl.id === _activePlaylistId) {
          _playlist = targetPl.tracks;
        }
        _savePlaylist();
        _renderSidebarPlaylists();
        _updateDropdownSelect(document.getElementById('music-modal'));
        _renderLibraryTrackRows(listContainer, headerContainer);
      }
    });
  });
}

// 4. Search View (Synced with Topbar Pill Search)
function _renderSearchView(container) {
  const topInput = document.getElementById('aeri-topbar-search');
  const topClear = document.getElementById('aeri-search-clear');
  if (topInput && topInput.value !== _searchQuery) topInput.value = _searchQuery;
  if (topClear) topClear.style.display = _searchQuery ? 'inline-flex' : 'none';

  let html = `
    <div class="music-view-header">
      <div class="music-view-title">
        <span>${_searchQuery ? `Search: "${_escapeHtml(_searchQuery)}"` : 'Search'}</span>
      </div>
      <button type="button" id="search-back-explore-btn" class="music-chip">Explore Genres</button>
    </div>

    <div class="music-filter-chips">
      <button type="button" class="music-chip ${_searchFilter === 'songs' ? 'active' : ''}" data-filter="songs">Songs</button>
      <button type="button" class="music-chip ${_searchFilter === 'videos' ? 'active' : ''}" data-filter="videos">Videos</button>
      <button type="button" class="music-chip ${_searchFilter === 'playlists' ? 'active' : ''}" data-filter="playlists">Playlists</button>
      <button type="button" class="music-chip ${_searchFilter === 'albums' ? 'active' : ''}" data-filter="albums">Albums</button>
    </div>
  `;

  if (_searchResults.length === 0) {
    html += `
      <div class="music-list-empty">
        <div style="font-weight:600;color:var(--aeri-text);margin-bottom:4px;">${_searchQuery ? 'No results found' : 'Search YouTube Music'}</div>
        <div>${_searchQuery ? 'Try another keyword or switch category filter above.' : 'Use the search bar above and press Enter.'}</div>
      </div>
    `;
  } else {
    _searchResults.forEach((item, idx) => {
      const isPlayable = item.type === 'song' || item.type === 'video';
      const isActive = isPlayable && item.videoId === _activeVideoId;
      html += `
        <div class="music-track-row ${isActive ? 'active' : ''}" role="button" tabindex="0" data-video-id="${item.videoId || ''}" data-browse-id="${item.browseId || ''}" aria-label="${isPlayable ? 'Play' : 'Open'} ${_escapeHtml(item.title || item.name || 'Result')}">
          <span class="aeri-row-num">${isActive && _isPlaying ? '▶' : idx + 1}</span>
          <img src="${item.thumbnail}" class="music-track-thumb" width="40" height="40" alt="" loading="lazy">
          <div class="music-track-info">
            <div class="music-track-title">${_escapeHtml(item.title || item.name || 'Untitled')}</div>
            <div class="music-track-artist">${_escapeHtml(item.artist || item.author || item.subscribers || 'YouTube Music')}</div>
          </div>
          ${item.duration ? `<span class="aeri-row-dur">${_escapeHtml(item.duration)}</span>` : ''}
          ${isPlayable ? `
            <button type="button" class="music-ctrl-btn add-search-btn" data-video-id="${item.videoId}" data-title="${_escapeHtml(item.title || '')}" data-artist="${_escapeHtml(item.artist || '')}" title="Save to playlist" aria-label="Save ${_escapeHtml(item.title || 'Track')} to playlist">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
            </button>
          ` : ''}
        </div>
      `;
    });
  }

  container.innerHTML = html;

  container.querySelector('#search-back-explore-btn')?.addEventListener('click', () => {
    _openDefaultExploreChill(true);
  });

  if (!_searchQuery && topInput && document.activeElement !== topInput) {
    setTimeout(() => topInput.focus(), 40);
  }

  container.querySelectorAll('.music-chip[data-filter]').forEach(chip => {
    chip.addEventListener('click', () => {
      _searchFilter = chip.dataset.filter;
      if (_searchQuery) _performSearch();
      else _renderActiveView();
    });
  });

  container.querySelectorAll('.music-track-row').forEach(row => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('.add-search-btn')) return;
      const vid = row.dataset.videoId;
      const browseId = row.dataset.browseId;
      if (vid) {
        const title = row.querySelector('.music-track-title')?.textContent?.trim() || '';
        const artist = row.querySelector('.music-track-artist')?.textContent?.trim() || '';
        const thumb = row.querySelector('.music-track-thumb')?.src || '';
        _playWithGenreRadio(vid, { videoId: vid, title, artist, thumbnail: thumb });
      } else if (browseId) {
        const title = row.querySelector('.music-track-title')?.textContent || 'Selected Playlist';
        const thumb = row.querySelector('.music-track-thumb')?.src || '';
        _selectAndExplorePlaylist(browseId, title, thumb);
      }
    });
  });

  container.querySelectorAll('.add-search-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      _addTrackToPlaylist({ videoId: btn.dataset.videoId, title: btn.dataset.title, artist: btn.dataset.artist });
    });
  });
}

// 5. Aeri Floating Bottom Player Bar, Up Next Queue Drawer & Now Playing Overlay
function _renderNowPlayingDeck() {
  const modal = document.getElementById('music-modal');
  if (!modal) return;
  const deck = modal.querySelector('#music-right-deck');
  const queueDrawer = modal.querySelector('#aeri-queue-drawer');
  const npOverlay = modal.querySelector('#aeri-nowplaying-overlay');
  const shell = modal.querySelector('.aeri-shell');
  if (!deck) return;
  if (shell) shell.classList.toggle('np-fullscreen', !!_npOpen);

  const activeTrack = _getActiveTrack();
  const coverUrl = _activeVideoId ? `https://img.youtube.com/vi/${_activeVideoId}/hqdefault.jpg` : '';
  const thumbSmall = activeTrack?.thumbnail || (_activeVideoId ? `https://img.youtube.com/vi/${_activeVideoId}/mqdefault.jpg` : '');
  const title = activeTrack ? activeTrack.title : 'Nothing playing';
  const artist = activeTrack ? (activeTrack.artist || 'YouTube Music') : 'Pick a track to listen';
  const isSaved = _isTrackSaved(_activeVideoId);
  const volPct = Math.round((_isMuted ? 0 : _currentVolume) * 100);
  const queueTracks = _getActiveQueue() || [];

  // A. Floating Bottom Bar
  deck.innerHTML = `
    <div class="aeri-progress-wrap" title="Seek">
      <div class="aeri-progress-track">
        <div class="aeri-progress-fill" id="aeri-progress-fill"></div>
      </div>
      <input type="range" id="player-progress" class="music-progress-bar" min="0" max="100" value="0" aria-label="Playback Progress">
    </div>

    <div class="aeri-bar-left">
      <button type="button" id="aeri-bar-song-trigger" class="aeri-bar-song-trigger" title="${_npOpen ? 'Hide Now Playing' : 'Expand Now Playing'}" aria-label="${_npOpen ? 'Hide Now Playing' : 'Expand Now Playing'}">
        ${_activeVideoId
          ? `<img src="${thumbSmall}" class="aeri-bar-cover" width="50" height="50" alt="" onerror="this.style.opacity='0.4';">`
          : `<div class="aeri-bar-cover-empty"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`
        }
        <div class="aeri-bar-meta">
          <div class="aeri-bar-title">${_escapeHtml(title)}</div>
          <div class="aeri-bar-artist">${_escapeHtml(artist)}</div>
        </div>
      </button>
      <button type="button" id="player-add-to-playlist" class="music-ctrl-btn ${isSaved ? 'active' : ''}" title="${isSaved ? 'Remove from Library' : 'Save to Library'}" aria-label="${isSaved ? 'Remove from Library' : 'Save to Library'}">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="${isSaved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
        </svg>
      </button>
    </div>

    <div class="aeri-bar-center">
      <div class="aeri-bar-transport">
        <button type="button" id="player-shuffle" class="music-ctrl-btn ${_isShuffle ? 'active' : ''}" title="Shuffle" aria-label="Shuffle">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
        </button>
        <button type="button" id="player-prev" class="music-ctrl-btn" title="Previous" aria-label="Previous track">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="19 20 9 12 19 4 19 20"/><rect x="5" y="4" width="2" height="16"/></svg>
        </button>
        <button type="button" id="player-play" class="music-ctrl-btn primary" title="${_isPlaying ? 'Pause' : 'Play'}" aria-label="${_isPlaying ? 'Pause' : 'Play'}">
          <svg id="pl-icon-play" width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="display:${_isPlaying ? 'none' : 'block'};margin-left:1px;"><polygon points="5 3 19 12 5 21 5 3"/></svg>
          <svg id="pl-icon-pause" width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="display:${_isPlaying ? 'block' : 'none'};"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
        </button>
        <button type="button" id="player-next" class="music-ctrl-btn" title="Next" aria-label="Next track">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="5 4 15 12 5 20 5 4"/><rect x="17" y="4" width="2" height="16"/></svg>
        </button>
        <button type="button" id="player-repeat" class="music-ctrl-btn ${_repeatMode !== 'off' ? 'active' : ''}" title="Repeat: ${_repeatMode.toUpperCase()}" aria-label="Repeat mode: ${_repeatMode}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>${_repeatMode === 'one' ? '<circle cx="12" cy="12" r="2.5" fill="currentColor"/>' : ''}</svg>
        </button>
      </div>
      <div class="aeri-bar-time">
        <span id="player-time-current">0:00</span> / <span id="player-time-total">0:00</span>
      </div>
    </div>

    <div class="aeri-bar-right">
      <div class="aeri-vol-group">
        <button type="button" id="bar-mute-btn" class="music-ctrl-btn" title="${_isMuted ? 'Unmute' : 'Mute'}" aria-label="${_isMuted ? 'Unmute audio' : 'Mute audio'}"></button>
        <input type="range" id="bar-volume-slider" class="aeri-vol-slider" min="0" max="100" value="${volPct}" aria-label="Volume">
      </div>
      <button type="button" id="bar-lyrics-btn" class="music-ctrl-btn ${_npOpen && _deckViewMode === 'lyrics' ? 'active' : ''}" title="Lyrics" aria-label="Toggle lyrics">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/></svg>
      </button>
      <button type="button" id="bar-queue-btn" class="music-ctrl-btn ${(_npOpen && _deckViewMode === 'queue') || (!_npOpen && _queueDrawerOpen) ? 'active' : ''}" title="Up Next Queue" aria-label="Toggle Up Next queue">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
      </button>
      <button type="button" id="bar-expand-btn" class="music-ctrl-btn ${_npOpen ? 'active' : ''}" title="${_npOpen ? 'Collapse Now Playing' : 'Expand Now Playing'}" aria-label="${_npOpen ? 'Collapse Now Playing' : 'Expand Now Playing'}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">${_npOpen ? '<polyline points="6 9 12 15 18 9"/>' : '<polyline points="18 15 12 9 6 15"/>'}</svg>
      </button>
    </div>
  `;

  _syncVolumeIcons();

  // B. Right Queue Drawer
  if (queueDrawer) {
    queueDrawer.classList.toggle('open', !!_queueDrawerOpen);
    queueDrawer.innerHTML = `
      <div class="aeri-queue-head">
        <span class="aeri-queue-title">Up Next</span>
        <button type="button" id="aeri-queue-close" class="aeri-icon-btn" title="Close queue" aria-label="Close Up Next queue">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
      <div class="aeri-queue-list">
        ${queueTracks.length === 0
          ? '<div class="music-list-empty">Queue is empty.</div>'
          : queueTracks.slice(0, 45).map((t, qIdx) => {
              const isCurr = t.videoId === _activeVideoId;
              const qThumb = t.thumbnail || (t.videoId ? `https://img.youtube.com/vi/${t.videoId}/default.jpg` : '');
              return `
                <div class="music-queue-item ${isCurr ? 'active' : ''}" role="button" tabindex="0" data-video-id="${t.videoId}" data-queue-index="${qIdx}" aria-label="Play ${_escapeHtml(t.title || 'Track')}">
                  <img src="${qThumb}" class="music-queue-thumb" width="40" height="40" alt="" loading="lazy" onerror="this.style.opacity='0.3';">
                  <div class="music-queue-info">
                    <div class="music-queue-title">${_escapeHtml(t.title || 'Unknown Title')}</div>
                    <div class="music-queue-artist">${_escapeHtml(t.artist || 'YouTube Music')}</div>
                  </div>
                  ${isCurr ? '<span style="font-size:11px;color:var(--aeri-red);">▶</span>' : ''}
                </div>
              `;
            }).join('')
        }
      </div>
    `;

    queueDrawer.querySelector('#aeri-queue-close')?.addEventListener('click', () => {
      _queueDrawerOpen = false;
      _renderNowPlayingDeck();
    });
    queueDrawer.querySelectorAll('.music-queue-item').forEach(item => {
      item.addEventListener('click', () => {
        const vid = item.dataset.videoId;
        if (vid && vid !== _activeVideoId) {
          _playVideo(vid, _activeQueueSource);
        }
      });
    });
  }

  // C. Full-Stage Now Playing Overlay (Split Cover + Karaoke Lyrics / Up Next)
  if (npOverlay) {
    npOverlay.classList.toggle('open', !!_npOpen);
    let npRightHtml = '';
    if (_deckViewMode === 'lyrics') {
      const hasSynced = _syncedLyrics.length > 0;
      npRightHtml = `<div class="music-synced-lyrics-container ${hasSynced ? 'is-comic-mode' : ''}" id="music-synced-lyrics-container">`;
      if (_isFetchingLyrics) {
        npRightHtml += '<div class="music-lyrics-state">Memuat lirik...</div>';
      } else if (hasSynced) {
        const isWaiting = _activeLyricIndex < 0;
        const displayIdx = isWaiting ? 0 : Math.min(_activeLyricIndex, _syncedLyrics.length - 1);
        const item = _syncedLyrics[displayIdx];
        const rendered = _renderComicWordsHtml(item.text, displayIdx);
        npRightHtml += `
          <div class="music-comic-stage" id="music-comic-stage" aria-live="polite">
            <button type="button" class="music-comic-line ${isWaiting ? 'is-waiting' : 'is-pop'}" id="music-comic-line" data-rows="${rendered.rowCount}" data-time="${item.timeSec}" aria-label="Putar dari baris: ${_escapeHtml(item.text)}">${rendered.html}</button>
          </div>
        `;
      } else if (_lyricsRaw) {
        npRightHtml += `<div class="music-lyrics-raw">${_escapeHtml(_lyricsRaw)}</div>`;
      } else {
        npRightHtml += '<div class="music-lyrics-state">Lirik tidak tersedia untuk lagu ini.</div>';
      }
      npRightHtml += '</div>';
    } else {
      npRightHtml = `<div class="aeri-queue-list">${
        queueTracks.length === 0
          ? '<div class="music-list-empty">Queue is empty.</div>'
          : queueTracks.slice(0, 50).map((t, qIdx) => {
              const isCurr = t.videoId === _activeVideoId;
              const qThumb = t.thumbnail || (t.videoId ? `https://img.youtube.com/vi/${t.videoId}/default.jpg` : '');
              return `
                <div class="music-queue-item ${isCurr ? 'active' : ''}" role="button" tabindex="0" data-video-id="${t.videoId}" data-queue-index="${qIdx}" aria-label="Play ${_escapeHtml(t.title || 'Track')}">
                  <img src="${qThumb}" class="music-queue-thumb" width="40" height="40" alt="" loading="lazy" onerror="this.style.opacity='0.3';">
                  <div class="music-queue-info">
                    <div class="music-queue-title">${_escapeHtml(t.title || 'Unknown Title')}</div>
                    <div class="music-queue-artist">${_escapeHtml(t.artist || 'YouTube Music')}</div>
                  </div>
                  ${isCurr ? '<span style="font-size:11px;color:var(--aeri-red);">▶</span>' : ''}
                </div>
              `;
            }).join('')
      }</div>`;
    }

    const showSyncControl = _deckViewMode === 'lyrics' && _syncedLyrics.length > 0;
    const syncControlHtml = showSyncControl
      ? `
        <div class="music-lyrics-sync-bar" role="group" aria-label="Atur kecepatan sinkronisasi lirik">
          <button type="button" class="music-lyrics-sync-btn" id="lyrics-offset-minus" title="Lirik lebih lambat (-0.5d)" aria-label="Perlambat lirik 0.5 detik">&minus;</button>
          <button type="button" class="music-lyrics-sync-readout ${_lyricsOffsetSec !== 0 ? 'is-active' : ''}" id="lyrics-offset-reset" title="Klik untuk reset timing lirik ke 0.0d" aria-label="Reset offset lirik">${_formatLyricsOffset(_lyricsOffsetSec)}</button>
          <button type="button" class="music-lyrics-sync-btn" id="lyrics-offset-plus" title="Lirik lebih cepat (+0.5d)" aria-label="Percepat lirik 0.5 detik">+</button>
        </div>
      `
      : '';

    const isLyricsMode = _deckViewMode === 'lyrics';
    const coverHtml = isLyricsMode
      ? `
        <div class="aeri-np-vinyl ${_isPlaying && _activeVideoId ? '' : 'is-paused'}" id="music-vinyl-disc" aria-label="Cover album piringan berputar">
          <div class="aeri-np-vinyl-rotor">
            ${_activeVideoId
              ? `<img src="${coverUrl}" id="music-cover-img" class="aeri-np-vinyl-art" width="340" height="340" alt="Cover art" onerror="this.style.opacity='0.4';">`
              : `<div class="aeri-np-vinyl-art-empty"><svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`
            }
          </div>
          <div class="aeri-np-vinyl-sheen" aria-hidden="true"></div>
          <div class="aeri-np-vinyl-hole" aria-hidden="true"></div>
        </div>
      `
      : (_activeVideoId
          ? `<img src="${coverUrl}" id="music-cover-img" class="aeri-np-cover" width="340" height="340" alt="Cover art" onerror="this.style.opacity='0.4';">`
          : `<div class="aeri-np-cover-empty"><svg width="52" height="52" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div>`
        );

    npOverlay.innerHTML = `
      <div class="aeri-np-header">
        ${syncControlHtml}
        <button type="button" class="aeri-icon-btn" id="np-close-btn" title="Close Now Playing" aria-label="Close Now Playing">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
        </button>
      </div>
      <div class="aeri-np-body">
        <div class="aeri-np-left">
          ${coverHtml}
          <div class="aeri-np-meta">
            <div class="aeri-np-title">${_escapeHtml(title)}</div>
            <div class="aeri-np-artist">${_escapeHtml(artist)}</div>
          </div>
        </div>
        <div class="aeri-np-right">
          ${npRightHtml}
        </div>
      </div>
    `;

    if (_deckViewMode === 'lyrics' && _syncedLyrics.length > 0 && _npOpen) {
      const parentModal = document.getElementById('music-modal');
      if (parentModal) requestAnimationFrame(() => _fitComicLineSize(parentModal));
    }

    npOverlay.querySelector('#lyrics-offset-minus')?.addEventListener('click', () => _adjustLyricsOffset(-0.5));
    npOverlay.querySelector('#lyrics-offset-plus')?.addEventListener('click', () => _adjustLyricsOffset(0.5));
    npOverlay.querySelector('#lyrics-offset-reset')?.addEventListener('click', () => _adjustLyricsOffset(0, true));
    npOverlay.querySelector('#np-close-btn')?.addEventListener('click', () => {
      _npOpen = false;
      _renderNowPlayingDeck();
      _updateNavTabStyles();
    });
    npOverlay.querySelector('#music-comic-line')?.addEventListener('click', (e) => {
      const sec = parseFloat(e.currentTarget.dataset.time);
      if (!Number.isNaN(sec) && _audioPlayer) {
        _audioPlayer.currentTime = Math.max(0, sec - _lyricsOffsetSec);
        if (_audioPlayer.paused) _audioPlayer.play().catch(() => {});
      }
    });
    npOverlay.querySelectorAll('.music-lyric-line[data-time]').forEach(line => {
      line.addEventListener('click', () => {
        const sec = parseFloat(line.dataset.time);
        if (!Number.isNaN(sec) && _audioPlayer) {
          _audioPlayer.currentTime = sec;
          if (_audioPlayer.paused) _audioPlayer.play().catch(() => {});
        }
      });
    });
    npOverlay.querySelectorAll('.music-queue-item').forEach(item => {
      item.addEventListener('click', () => {
        const vid = item.dataset.videoId;
        if (vid && vid !== _activeVideoId) {
          _playVideo(vid, _activeQueueSource);
        }
      });
    });
  }

  // Wire floating bar actions
  deck.querySelector('#aeri-bar-song-trigger')?.addEventListener('click', () => {
    _npOpen = !_npOpen;
    if (_npOpen) _queueDrawerOpen = false;
    _renderNowPlayingDeck();
    _updateNavTabStyles();
  });
  deck.querySelector('#bar-expand-btn')?.addEventListener('click', () => {
    _npOpen = !_npOpen;
    if (_npOpen) _queueDrawerOpen = false;
    _renderNowPlayingDeck();
    _updateNavTabStyles();
  });
  deck.querySelector('#bar-lyrics-btn')?.addEventListener('click', () => {
    if (_npOpen && _deckViewMode === 'lyrics') {
      _npOpen = false;
    } else {
      _deckViewMode = 'lyrics';
      _npOpen = true;
      _queueDrawerOpen = false;
    }
    _renderNowPlayingDeck();
    _updateNavTabStyles();
  });
  deck.querySelector('#bar-queue-btn')?.addEventListener('click', () => {
    if (_npOpen) {
      if (_deckViewMode === 'queue') {
        _npOpen = false;
      } else {
        _deckViewMode = 'queue';
        _queueDrawerOpen = false;
      }
    } else {
      _queueDrawerOpen = !_queueDrawerOpen;
    }
    _renderNowPlayingDeck();
    _updateNavTabStyles();
  });
  deck.querySelector('#bar-mute-btn')?.addEventListener('click', _toggleMute);
  deck.querySelector('#bar-volume-slider')?.addEventListener('input', (e) => {
    _setVolume(parseFloat(e.target.value) / 100, true);
  });

  deck.querySelector('#player-play')?.addEventListener('click', _togglePlayPause);
  deck.querySelector('#player-add-to-playlist')?.addEventListener('click', () => {
    if (_activeVideoId) {
      _toggleTrackSaved({
        videoId: _activeVideoId,
        title: activeTrack ? activeTrack.title : `Track ${_activeVideoId}`,
        artist: activeTrack ? activeTrack.artist : 'YouTube Music',
        thumbnail: coverUrl
      });
    }
  });
  deck.querySelector('#player-shuffle')?.addEventListener('click', _toggleShuffle);
  deck.querySelector('#player-prev')?.addEventListener('click', _playPrevious);
  deck.querySelector('#player-next')?.addEventListener('click', () => _playNext(false));
  deck.querySelector('#player-repeat')?.addEventListener('click', _toggleRepeat);

  const progressSlider = deck.querySelector('#player-progress');
  const progressFill = deck.querySelector('#aeri-progress-fill');
  if (progressSlider) {
    progressSlider.addEventListener('input', (e) => {
      _isScrubbing = true;
      const pct = parseFloat(e.target.value) || 0;
      if (progressFill) progressFill.style.width = `${pct}%`;
      if (_audioPlayer && _audioPlayer.duration) {
        const duration = _audioPlayer.duration || 0;
        const seekSec = (pct / 100) * duration;
        const currentEl = deck.querySelector('#player-time-current');
        if (currentEl) currentEl.textContent = _formatTime(seekSec);
      }
    });
    progressSlider.addEventListener('change', (e) => {
      _isScrubbing = false;
      if (_audioPlayer && _audioPlayer.duration) {
        const duration = _audioPlayer.duration || 0;
        const seekSec = (parseFloat(e.target.value) / 100) * duration;
        _audioPlayer.currentTime = seekSec;
      }
    });
  }

  if (_audioPlayer && _audioPlayer.duration) {
    _updateProgressUI(_audioPlayer.currentTime || 0, _audioPlayer.duration || 0);
  }
}

function _renderNowPlayingView() {
  _npOpen = true;
  _renderNowPlayingDeck();
  _updateNavTabStyles();
}

// --- Exports (Dedicated Full-View Mode like Cinema) ---
export async function openPanel() {
  const container = _ensureMusicContainer();
  let modal = document.getElementById('music-modal');
  if (!modal || !container.contains(modal)) modal = _buildModal();

  document.body.classList.add('music-active');
  document.body.classList.remove('home-active', 'cinema-active', 'gdrive-active', 'tgdrive-active', 'getanything-active', 'extras-active');

  if (window.movieModule && window.movieModule.closePanel) {
    try { window.movieModule.closePanel(); } catch (_) {}
  }
  if (window.gdriveModule && window.gdriveModule.closePanel) {
    try { window.gdriveModule.closePanel(); } catch (_) {}
  }
  if (window.tgdriveModule && window.tgdriveModule.closePanel) {
    try { window.tgdriveModule.closePanel(); } catch (_) {}
  }
  if (window.getAnythingModule && window.getAnythingModule.closePanel) {
    try { window.getAnythingModule.closePanel(); } catch (_) {}
  }
  if (window.documentModule && typeof window.documentModule.closePanel === 'function') {
    try { window.documentModule.closePanel(undefined, true); } catch (_) {}
  }

  const homeContainer = document.getElementById('home-container');
  if (homeContainer) homeContainer.classList.add('hidden');
  const extrasContainer = document.getElementById('extras-container');
  if (extrasContainer) extrasContainer.classList.add('hidden');
  const chatContainer = document.getElementById('chat-container');
  if (chatContainer) chatContainer.style.display = 'none';
  const addWrap = document.getElementById('home-add-widget-wrap');
  if (addWrap) addWrap.hidden = true;

  container.classList.remove('hidden');
  container.style.display = 'flex';
  modal.classList.remove('hidden', 'modal-minimized');
  modal.style.display = 'flex';
  _open = true;
  _syncMusicDockChip();

  // Load playlists and feeds asynchronously in parallel
  _loadPlaylist().then(() => {
    _renderActiveView();
    _renderNowPlayingDeck();
  }).catch(() => {});

  _loadRecentTracks();
  _loadLastTrack();
  _loadHomeFeed();
  _updateNavTabStyles();
  _renderActiveView();
  _renderNowPlayingDeck();
}

export function minimizePanel() {
  closePanel();
}

export function closePanel() {
  // Keep _audio running in background when switching tabs!
  const container = document.getElementById('music-container');
  if (container) {
    container.classList.add('hidden');
    container.style.display = '';
  }
  document.body.classList.remove('music-active');
  _open = false;
  const topbarMusicBtn = document.getElementById('topbar-music-btn');
  if (topbarMusicBtn) {
    topbarMusicBtn.classList.toggle('mini-playing', !!_isPlaying);
  }
}

export function isOpen() {
  return document.body.classList.contains('music-active');
}

export function togglePanel() {
  if (isOpen()) {
    closePanel();
    if (window.homeModule && window.homeModule.showHome) {
      window.homeModule.showHome();
    }
  } else {
    openPanel();
  }
}

export function getMusicState() {
  return {
    isPlaying: _isPlaying,
    activeVideoId: _activeVideoId,
    track: _getActiveTrack(),
  };
}

export function togglePlayPause() {
  _togglePlayPause();
}

export function playNext() {
  _playNext();
}

export function playPrevious() {
  _playPrevious();
}

export function getLyrics() {
  return {
    syncedLyrics: _syncedLyrics || [],
    rawLyrics: _lyricsRaw || null,
    isFetching: _isFetchingLyrics,
    activeIndex: _activeLyricIndex,
  };
}

export function seekTo(seconds) {
  if (_audioPlayer && !isNaN(seconds)) {
    _audioPlayer.currentTime = seconds;
  }
}

const musicModule = {
  openPanel,
  closePanel,
  togglePanel,
  isOpen,
  getMusicState,
  togglePlayPause,
  playNext,
  playPrevious,
  getLyrics,
  seekTo,
};

window.musicModule = musicModule;
export default musicModule;
