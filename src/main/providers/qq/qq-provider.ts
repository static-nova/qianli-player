import { getQualityFallbackOrder } from '@shared/audio-quality';
import { detectShareTarget } from '@shared/share-url';
import { parseLyricsBundle } from '@shared/lyrics';
import type {
  SearchSuggestResult, HotSearchItem, UnifiedPlaylist, ToplistItem, ArtistDetailData, AlbumDetailData,
  ShareResolveResult, LyricLine, AudioQuality
} from '@shared/types';
import type { ProviderCredentialPayload as Payload } from '@main/storage/credential-store';
import { ProviderError, type MusicProvider, type RawStreamResult } from '@main/providers/provider.interface';
import { GuestRestriction, QQ_REFERER, invalidResponse } from './qq-client';
import { type QQData, text, entityId, mapQQSuggestions, mapQQToplist, decodeQQLyric } from './qq-mapper';
import { randomBytes } from 'node:crypto';
import { PROVIDER_DESCRIPTORS } from '@shared/providers';
import type { SearchType, SearchPageResult, UnifiedTrack } from '@shared/types';
import { QQAuth } from './qq-auth';
import { count, record, rows, mapQQTrack, mapQQPlaylist, mapQQArtist, mapQQAlbum } from './qq-mapper';

const formats: Partial<Record<AudioQuality, [string, string, number]>> = {
  hires: ['RS01', 'flac', 2304000], lossless: ['F000', 'flac', 1411200],
  exhigh: ['M800', 'mp3', 320000], higher: ['M500', 'mp3', 128000], standard: ['C400', 'm4a', 96000]
};

function optionalGuestData(error: unknown): QQData {
  if (error instanceof GuestRestriction) return {};
  throw error;
}

function tracks(list: unknown): UnifiedTrack[] {
  return rows(list).map(mapQQTrack).filter(t => t.id);
}

function mediaUrl(value: unknown, sip: unknown): URL | undefined {
  const path = text(value);
  if (!path) return;
  const bases = Array.isArray(sip) && sip.length ? sip : ['https://isure.stream.qqmusic.qq.com/'];
  for (const base of bases) {
    if (typeof base !== 'string' || !URL.canParse(path, base)) continue;
    const url = new URL(path, base);
    if (url.username || url.password || url.port || !/^https?:$/.test(url.protocol)) continue;
    if (!/(^|\.)(qqmusic\.qq\.com|tc\.qq\.com)$/.test(url.hostname)) continue;
    if (!/\.(mp3|m4a|flac)$/i.test(url.pathname)) continue;
    url.protocol = 'https:';
    return url;
  }
}

const searchFields = {
  song: [0, 'song', 'txt.newclient.top'],
  playlist: [3, 'songlist', 'sizer.newclient.playlist'],
  album: [2, 'album', 'sizer.newclient.album'],
  artist: [1, 'singer', 'sizer.newclient.singer']
} as const;

export class QQProvider extends QQAuth implements MusicProvider {
  readonly id = 'qq';
  readonly capabilities = PROVIDER_DESCRIPTORS.qq.capabilities;

  async searchTracks(keyword: string, limit = 25, offset = 0): Promise<UnifiedTrack[]> {
    return (await this.searchComposite(keyword, 'song', limit, offset)).tracks;
  }

  async searchComposite(keyword: string, type: SearchType, limit = 30, offset = 0): Promise<SearchPageResult> {
    const q = keyword.trim();
    if (!q) {
      return {
        type, tracks: [], playlists: [], albums: [], artists: [],
        total: 0, hasMore: false, nextOffset: 0
      };
    }
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number.isFinite(limit) ? limit : 30)));
    const safeOffset = Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0));
    const [search_type, field, remoteplace] = searchFields[type];
    const page = Math.floor(safeOffset / safeLimit) + 1;
    const data = await this.withSession(auth => this.client.rpc('music.search.SearchCgiService', 'DoSearchForQQMusicDesktop', {
      query: q, search_type, remoteplace, searchid: randomBytes(19).toString('hex').slice(0, 37).toUpperCase(),
      num_per_page: safeLimit, page_num: page, grp: 1
    }, auth)).catch(error => {
      if (error instanceof GuestRestriction) return null;
      throw error;
    });
    if (!data) return this.publicSearch(q, type, safeLimit, safeOffset);
    const list = rows(record(record(data.body)[field]).list).slice(safeOffset % safeLimit);
    const nextOffset = safeOffset + list.length;
    const meta = record(data.meta);
    const total = count(meta.sum);
    const hasMore = list.length > 0 && (total ? nextOffset < total : count(meta.nextpage) > 0);
    return {
      type, total: total || nextOffset, nextOffset, hasMore,
      tracks: type === 'song' ? list.map(mapQQTrack).filter(t => t.id) : [],
      playlists: type === 'playlist' ? list.map(p => mapQQPlaylist(p)).filter(p => p.id) : [],
      artists: type === 'artist' ? list.map(mapQQArtist).filter(a => a.id) : [],
      albums: type === 'album' ? list.map(mapQQAlbum).filter(a => a.id) : []
    };
  }

  private async publicSearch(keyword: string, type: SearchType, limit: number, offset: number): Promise<SearchPageResult> {
    const suggestions = await this.getSearchSuggestions(keyword);
    const { songs, artists, albums, playlists } = suggestions;
    const hits = { song: songs, artist: artists, album: albums, playlist: playlists }[type];
    const page = hits.slice(offset, offset + Math.min(10, limit));
    const nextOffset = offset + page.length;
    const result: SearchPageResult = {
      type, total: hits.length, nextOffset, hasMore: nextOffset < hits.length,
      tracks: [], artists: [], albums: [], playlists: []
    };
    if (type === 'song') {
      const details = await Promise.allSettled(page.map(item => this.song(item.id)));
      result.tracks = details.flatMap((detail, i) => {
        const item = page[i];
        const track = detail.status === 'fulfilled' ? mapQQTrack(detail.value) : undefined;
        return track?.id === item.id ? [track] : [mapQQTrack({mid:item.id, name:item.name,
          singer: 'artist' in item ? [{name:item.artist}] : []})];
      });
    } else if (type === 'artist') result.artists = page.map(a => mapQQArtist({...a, mid:a.id}));
    else if (type === 'album') result.albums = page.map(a => mapQQAlbum({...a, mid:a.id}));
    else result.playlists = page.map(p => mapQQPlaylist({...p, tid:p.id}));
    return result;
  }

  async getSearchSuggestions(keyword: string): Promise<SearchSuggestResult> {
    const result = await this.client.cgi('splcloud/fcgi-bin/smartbox_new.fcg', { key: keyword, platform: 'yqq.json' });
    return mapQQSuggestions(result.data);
  }

  async getHotSearches(): Promise<HotSearchItem[]> {
    const data = await this.withSession(auth => this.client.rpc(
      'tencent_musicsoso_hotkey.HotkeyService', 'GetHotkeyForQQMusicPC',
      { search_id: '', uin: Number(auth?.accountId ?? 0) }, auth
    ));
    return rows(data.vec_hotkey ?? data.vec_reckey).map(p => ({
      searchWord: text(p.query ?? p.title), content: text(p.description), score: count(p.score)
    })).filter(p => p.searchWord);
  }

  private async created(auth?: Payload): Promise<UnifiedPlaylist[]> {
    if (!auth?.accountId) throw new ProviderError('AUTH_REQUIRED', '请先登录 QQ 音乐', 'qq');
    const list = await this.playlistPage(auth, true, 0);
    return list.filter(p => !count(p.invalid) && p.invalid !== true)
      .map(p => mapQQPlaylist(p, true)).filter(p => p.id);
  }

  private async playlistPage(auth: Payload, mine: boolean, offset: number): Promise<QQData[]> {
    const uin = auth.accountId!;
    try {
      const response = mine
        ? await this.client.rpc('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', { uin }, auth)
        : await this.client.rpc('music.musicasset.PlaylistFavRead', 'CgiGetPlaylistFavInfo', {
            uin: auth.extra?.encryptUin || auth.extra?.encrypt_uin || uin, offset, size: 100
          }, auth);
      const items = rows(mine ? response.v_playlist : response.v_list);
      if (items.length || offset) return items;
    } catch (err) {
      if (!(err instanceof ProviderError && err.code === 'NETWORK_ERROR')) throw err;
    }
    const web = mine
      ? await this.client.cgi('rsc/fcgi-bin/fcg_user_created_diss', {
          hostuin: uin, sin: '0', size: '200', platform: 'yqq.json', needNewCode: '0'
        }, auth)
      : await this.client.cgi('fav/fcgi-bin/fcg_get_profile_order_asset.fcg', {
          ct:'20', cid:'205360956', userid:uin, reqtype:'3', sin:String(offset), ein:String(offset+99),
          platform:'yqq.json', needNewCode:'0'
        }, auth);
    const data = record(web.data);
    const entries = mine ? data.disslist : data.cdlist;
    if (!Array.isArray(entries)) throw invalidResponse();
    return rows(entries);
  }

  async getUserPlaylists(): Promise<UnifiedPlaylist[]> {
    return this.withSession(async auth => {
      if (!auth?.accountId) throw new ProviderError('AUTH_REQUIRED', '请先登录 QQ 音乐', 'qq');
      const all = new Map<string, UnifiedPlaylist>();
      const optional = (err: unknown) => {
        if (!(err instanceof ProviderError && err.code === 'NETWORK_ERROR')) throw err;
      };
      try {
        for (const p of await this.created(auth)) all.set(p.id, p);
      } catch (error) { optional(error); }
      try {
        for (let offset = 0; offset < 10000;) {
          const list = await this.playlistPage(auth, false, offset);
          const before = all.size;
          for (const item of list) {
            const p = mapQQPlaylist(item);
            if (p.id && !all.has(p.id)) all.set(p.id, p);
          }
          if (list.length < 100 || before === all.size) break;
          offset += list.length;
        }
      } catch (error) {
        optional(error);
        if (!all.size) throw error;
      }
      return [...all.values()];
    });
  }

  private playlist(id: string, offset: number, limit: number, auth?: Payload): Promise<QQData> {
    const parsedId = Number(id);
    const disstid = /^\d+$/.test(id) && Number.isSafeInteger(parsedId) ? parsedId : id;
    return this.client.rpc('music.srfDissInfo.DissInfo', 'CgiGetDiss', {
      disstid, enc_host_uin: '', tag: true, userinfo: true, song_begin: offset, song_num: limit,
      onlysonglist: false, orderlist: true
    }, auth);
  }

  async getLikedTrackIds(): Promise<string[]> {
    return this.withSession(async auth => {
      const liked = (await this.created(auth)).find(p => p.isLiked);
      if (!liked) return [];
      const ids = new Set<string>();
      for (let offset = 0; offset < 100000;) {
        const data = await this.playlist(liked.id, offset, 200, auth);
        const list = rows(data.songlist);
        const before = ids.size;
        for (const track of list) {
          const id = entityId(track.mid ?? track.songmid);
          if (id) ids.add(id);
        }
        offset += list.length;
        if (before === ids.size || (!count(data.hasmore) && offset >= count(data.total_song_num))) break;
      }
      return [...ids];
    });
  }

  private readonly periods = new Map<string, string>();

  async getToplists(): Promise<ToplistItem[]> {
    const data = await this.withSession(auth => this.client.rpc('musicToplist.ToplistInfoServer', 'GetAll', {}, auth));
    const items: ToplistItem[] = [];
    for (const group of rows(data.group)) {
      for (const top of rows(group.toplist)) {
        const item = mapQQToplist(top);
        if (!item.playlist.id) continue;
        this.periods.set(item.playlist.id, text(top.period));
        items.push(item);
      }
    }
    return items;
  }

  async getPlaylistTracks(id: string, limit = 100, offset = 0, reportTotal?: (n: number, nextOffset?: number) => void): Promise<UnifiedTrack[]> {
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(Number.isFinite(limit) ? limit : 100)));
    const safeOffset = Math.max(0, Math.floor(Number.isFinite(offset) ? offset : 0));
    const top = /^top(\d+)$/.exec(id);
    const data = await this.withSession(auth => top
      ? this.client.rpc('musicToplist.ToplistInfoServer', 'GetDetail', {
        topId: Number(top[1]), offset: safeOffset, num: safeLimit, period: this.periods.get(id) ?? ''
      }, auth)
      : this.playlist(id, safeOffset, safeLimit, auth));
    const rawList = rows(top ? data.songInfoList : data.songlist);
    const rawTotal = top ? record(data.data).totalNum : (data.total_song_num ?? record(data.dirinfo).songnum);
    if (rawTotal !== undefined && rawTotal !== null) {
      reportTotal?.(count(rawTotal), safeOffset + rawList.length);
    }
    return tracks(rawList);
  }

  async getArtistDetail(id: string): Promise<ArtistDetailData> {
    const params = { singerMid: id, begin: 0, num: 50, order: 1 };
    const [detail, songs, albums] = await this.withSession(auth => Promise.all([
      this.client.rpc('music.musichallSinger.SingerInfoInter', 'GetSingerDetail', {
        singer_mids: [id], pic: 1, group_singer: 1, wiki_singer: 1, ex_singer: 1
      }, auth).catch(optionalGuestData),
      this.client.rpc('music.musichallSong.SongListInter', 'GetSingerSongList', params, auth),
      this.client.rpc('music.musichallAlbum.AlbumListServer', 'GetAlbumList', params, auth).catch(optionalGuestData)
    ]));
    const singer = rows(detail.singer_list)[0];
    const fallback = rows(songs.songList).flatMap(item => rows(record(item.songInfo ?? item).singer))
      .find(artist => artist.mid === id);
    if (!singer && !fallback) throw invalidResponse();
    return {
      artist: mapQQArtist({ ...record(singer?.basic_info ?? fallback), mid: id, pic: record(singer?.pic).pic,
        albumNum: albums.total, songNum: songs.totalNum }),
      briefDesc: text(record(singer?.ex_info).desc), hotTracks: tracks(songs.songList),
      albums: rows(albums.albumList).map(mapQQAlbum).filter(a => a.id)
    };
  }

  async getAlbumDetail(id: string): Promise<AlbumDetailData> {
    const [detail, songs] = await this.withSession(auth => Promise.all([
      this.client.rpc('music.musichallAlbum.AlbumInfoServer', 'GetAlbumDetail', { albumMid: id }, auth),
      this.client.rpc('music.musichallAlbum.AlbumSongList', 'GetAlbumSongList', {
        albumMid: id, begin: 0, num: 1000, order: 2
      }, auth).catch(optionalGuestData)
    ]));
    const basic = record(detail.basicInfo);
    return {
      album: mapQQAlbum({ ...basic, mid: id, singerList: record(detail.singer).singerList, songNum: songs.totalNum }),
      description: text(basic.desc ?? detail.desc), tracks: tracks(songs.songList)
    };
  }

  private async song(id: string, auth?: Payload): Promise<QQData> {
    const data = await this.client.rpc('music.pf_song_detail_svr', 'get_song_detail_yqq',
      /^\d+$/.test(id) ? { song_id: Number(id) } : { song_mid: id }, auth);
    return record(data.track_info ?? rows(data.tracks)[0]);
  }

  async resolveShare(kind: 'track' | 'playlist' | 'shortlink', input: string): Promise<ShareResolveResult> {
    const invalid = () => new ProviderError('INVALID_SHARE_URL', 'QQ 音乐分享链接无效', 'qq');
    if (kind === 'shortlink') {
      let target = detectShareTarget(input);
      for (let hop = 0; hop < 4 && target?.provider === 'qq' && target.kind === 'shortlink'; hop++) {
        const url = new URL(target.url);
        if (url.hostname !== 'c6.y.qq.com' || url.username || url.password || url.port) throw invalid();
        url.protocol = 'https:';
        const response = await this.client.request(url.href, {}, true);
        const location = response.headers.get('location');
        if (!location || !URL.canParse(location, url)) throw invalid();
        target = detectShareTarget(new URL(location, url).href);
      }
      if (!target?.id || target.provider !== 'qq' || target.kind === 'shortlink') throw invalid();
      return this.resolveShare(target.kind, target.id);
    }
    if (!entityId(input, kind)) throw invalid();
    if (kind === 'track') {
      const track = mapQQTrack(await this.withSession(auth => this.song(input, auth)));
      if (!track.id) throw invalid();
      return { provider: 'qq', track };
    }
    const data = await this.withSession(auth => this.playlist(input, 0, 1, auth));
    if (!data.dirinfo) throw invalid();
    const playlist = mapQQPlaylist({ ...record(data.dirinfo), tid: input, songnum: data.total_song_num });
    return { provider: 'qq', playlist };
  }

  async getLyrics(trackId: string): Promise<LyricLine[]> {
    return this.withSession(async auth => {
      let data: QQData;
      try {
        data = await this.client.rpc('music.musichallSong.PlayLyricInfo', 'GetPlayLyricInfo', {
          songMID: trackId, trans: 1, roma: 0, crypt: 0, qrc: 1
        }, auth);
        const lyric = decodeQQLyric(data.lyric);
        const lines = parseLyricsBundle({
          qrc: decodeQQLyric(data.qrc) || lyric, lrc: lyric, tlyric: decodeQQLyric(data.trans)
        });
        if (lines.length) return lines;
      } catch (err) {
        if (!(err instanceof GuestRestriction) && !(err instanceof ProviderError && err.code === 'NETWORK_ERROR')) {
          throw err;
        }
      }
      data = await this.client.cgi('lyric/fcgi-bin/fcg_query_lyric_new.fcg', { songmid: trackId, platform: 'yqq.json' }, auth);
      return parseLyricsBundle({ lrc: decodeQQLyric(data.lyric), tlyric: decodeQQLyric(data.trans) });
    });
  }

  async resolveRawStream(trackId: string, quality: AudioQuality = 'exhigh'): Promise<RawStreamResult> {
    return this.withSession(async auth => {
      const track = await this.song(trackId, auth);
      const file = record(track.file);
      const mid = entityId(file.media_mid) || trackId;
      const sizes: Partial<Record<AudioQuality, unknown>> = {
        hires: file.size_hires,
        lossless: file.size_flac,
        exhigh: file.size_320mp3,
        higher: file.size_128mp3,
        standard: file.size_96aac ?? file.size_48aac
      };
      const candidates = getQualityFallbackOrder('qq', quality).filter(level => sizes[level] !== 0);
      if (!candidates.length) candidates.push('standard');
      const hint = mapQQTrack(track).isPreviewOnly;
      let hadValidResponse = false;
      let lastError: unknown;
      for (const level of candidates) {
        const format = formats[level];
        if (!format) continue;
        const [prefix, ext] = format;
        let data: QQData;
        try {
          data = await this.client.rpc('music.vkey.GetVkey', 'UrlGetVkey', {
            guid: this.client.vkeyGuid(auth), songmid: [trackId], songtype: [0], uin: auth?.accountId ?? '0',
            loginflag: auth ? 1 : 0, platform: '20', filename: [prefix + mid + mid + '.' + ext], ctx: 0
          }, auth);
          hadValidResponse = true;
        } catch (err) {
          if (err instanceof ProviderError && (err.code === 'AUTH_EXPIRED' || err.code === 'RATE_LIMITED')) {
            throw err;
          }
          lastError = err;
          continue;
        }
        const item = rows(data.midurlinfo)[0];
        if (!item || Number(item.result ?? 0) !== 0) continue;
        const url = mediaUrl(item.purl, data.sip);
        if (!url) continue;
        const name = url.pathname.split('/').pop() ?? '';
        const upperName = name.toUpperCase();
        const actual = Object.entries(formats).find(([, f]) => upperName.startsWith(f[0]));
        const isL400 = upperName.startsWith('L400');
        const rawTrialFlag = item.is_try ?? item.isTrial;
        const hasExplicitTrialFlag = rawTrialFlag !== undefined && rawTrialFlag !== null;
        const explicitTrial =
          !!count(rawTrialFlag) || isL400 || url.searchParams.get('fromtag') === 'trial';
        const isHighTierFullStream =
          actual?.[0] === 'hires' || actual?.[0] === 'lossless' || actual?.[0] === 'exhigh';
        const isPreviewOnly =
          explicitTrial || (!hasExplicitTrialFlag && !isHighTierFullStream && !!hint);
        const resolvedQuality: AudioQuality =
          (actual?.[0] as AudioQuality) ?? (isL400 ? 'standard' : level);
        const resolvedBitrate =
          count(item.bitrate) || (actual ? actual[1][2] : isL400 ? 96000 : format[2]);
        return {
          url: url.href,
          headers: { Referer: QQ_REFERER },
          ttlMs: 10 * 60_000,
          isPreviewOnly,
          format: name.split('.').pop()?.toLowerCase(),
          quality: resolvedQuality,
          bitrate: resolvedBitrate
        };
      }
      if (!hadValidResponse && lastError) throw lastError;
      throw new ProviderError('UNAVAILABLE_TRACK', 'QQ 音乐暂无可播放音源', 'qq');
    });
  }
}
