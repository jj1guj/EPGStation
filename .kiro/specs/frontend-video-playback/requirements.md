# 要求仕様書

## 概要

Video playback は live watch、recorded direct watch、recorded streaming watch の route validation、player mapping、stream lifecycle、platform constraints、subtitle/player settings を扱う。

## 境界コンテキスト

- **対象範囲**: `/onair/watch`、`/recorded/watch`、`/recorded/streaming/:videoFileId`、player params、HLS/WebM/MP4/direct playback、platform constraints、error/empty。
- **対象外**: On Air list、Recorded list/detail、settings key/default。
- **隣接する期待事項**: playback preference は `frontend-settings-storage`、entrypoint は `frontend-onair` / `frontend-recorded` に従う。

## 要求

### 要求 1: route validation と player state

**目的:** ユーザーとして、不正な playback route でも stale player ではなく controlled state を見たい。

#### 受け入れ条件

1. `/onair/watch` の required query が不足または invalid のとき、EPGStation フロントエンドは stale player を残さず controlled empty/error state を表示する。
2. `/recorded/watch` の `videoId` が不足または invalid のとき、EPGStation フロントエンドは raw video player を作成しない。
3. `/recorded/watch` の `recordedId` が invalid で `videoId` が valid のとき、EPGStation フロントエンドは player を維持し、info card を抑制する。
4. `/recorded/streaming/:videoFileId` の `videoFileId`、`mode`、`streamingType` が invalid のとき、EPGStation フロントエンドは invalid API URL を作成しない。
5. route update で valid から invalid へ変わったとき、EPGStation フロントエンドは stale player state を reuse しない。
6. `/onair/watch` は `type` を `hls`、`m2ts`、`m2tsll`、`webm`、`mp4` を valid とし、`m2ts` は server config が m2ts mode を持つ場合だけ player param を作成する。画面操作では `frontend-onair` の stream 選択が M2TS を URL scheme 経由の外部 player へ渡すため watch route に入らず、watch route の m2ts は通常の画面操作では到達しない直リンク専用の入口として valid にする。
7. `/onair/watch` の `channel` と `mode` は finite integer とし、選択可能な live stream config/mode に存在する場合だけ player param を作成する。
8. `/recorded/streaming/:videoFileId` は `videoFileId`、`mode` を finite integer とし、`streamingType` を `webm`、`mp4`、`hls` かつ server config 上その video file type で有効な mode として検証する。`recordedId` は info card 用の optional finite integer として検証する。
9. `/recorded/streaming/:videoFileId` で `videoFileId`、`mode`、`streamingType` が invalid の場合、EPGStation フロントエンドは `VideoContainer` と info card を作成せず、invalid API path を組み立てない。
10. `/recorded/streaming/:videoFileId` で `recordedId` だけが invalid または欠落している場合、EPGStation フロントエンドは streaming player を維持し、recorded info card だけ描画しない。
11. controlled empty/error state の表示文言、inline 表示、snackbar 有無は design.md の「制御されたエラー / 空 UI」で固定し、redirect は要求しない。
12. controlled empty/error state は stale media element、実 URL、stack trace、環境固有 path を表示せず、player container の stable dimensions を維持する。
13. route validation の結果が有効か無効かに関わらず、EPGStation フロントエンドは data 取得と初期描画に必要な処理が完了した時点で scroll-data completion を通知する。

### 要求 2: direct / streaming player mapping

**目的:** ユーザーとして、選択した media type に対応する player で視聴したい。

#### 受け入れ条件

1. recorded direct watch では、EPGStation フロントエンドは raw video API source を使う。
2. recorded streaming で `streamingType=hls` のとき、EPGStation フロントエンドは HLS player mapping を使う。
3. recorded streaming で `streamingType=webm` または `mp4` のとき、EPGStation フロントエンドは corresponding streaming media source を使う。
4. live watch では、EPGStation フロントエンドは selected live stream type/mode に対応する player mapping を使う。
5. recorded info card fetch に失敗しても、EPGStation フロントエンドは playback 自体を fatal にしない。
6. recorded info card fetch failure は playback 非 fatal とし、`番組情報取得に失敗` を snackbar で通知する。live info card fetch と `ストリーム情報取得に失敗` snackbar は `frontend-onair` が所有する。
7. recorded display data がない場合、EPGStation フロントエンドは recorded info card を描画しない。
8. recorded direct watch route は raw video API source を使うが、通常 entrypoint では encoded file かつ `isPreferredPlayingOnWeb=true` で、server config の `recorded.encoded.hls` に `自動` が無い場合だけ生成される。
9. HLS playback の readiness polling は `GET /streams?isHalfWidth=<isHalfWidthDisplayed>` を使い、対象 stream が enabled になるまで timer で確認する。`isHalfWidthDisplayed` は settings-storage の channel display contract から読む。
10. React dev server 経由で HLS playback を確認するとき、EPGStation フロントエンドは `/streamfiles/stream:streamId.m3u8` を backend へ proxy し、playlist response が Vite SPA fallback HTML ではなく HLS manifest (`#EXTM3U`) になる構成を維持する。
11. recorded info card は `name` が無い場合タイトルを空文字として表示し、`startAt` または `endAt` が無い場合は時間帯行を、`channelName` が無い場合はチャンネル名行を描画しない。

### 要求 3: stream lifecycle と platform constraints

**目的:** ユーザーとして、streaming playback が browser/platform constraints に従って安定して動作してほしい。

#### 受け入れ条件

1. HLS playback では、EPGStation フロントエンドは stream start/keep/stop と readiness check を lifecycle として扱う。
2. HLS readiness timer、keep interval、pending wait は、stream が enabled にならないまま component destruction された場合でも cleanup される。
3. out-of-range seek 後に stream を restart するとき、EPGStation フロントエンドは playback rate と paused/playing state を維持する。
4. iOS Safari の recorded direct playback は encode 生成 MP4 と raw TS のどちらも ready として扱う。raw TS direct playback に controlled unsupported UI は表示せず、media element の decode/network error に委ねる。
5. media decode/network error の shared overlay は、別途 player-error design が追加されるまで導入しない。
6. HLS lifecycle error は shared media decode/network overlay ではなく stream lifecycle error として扱う。
7. HLS start failure、missing stream id、readiness timeout/abort は loading のままにせず、recoverable error state を表示し、timer/keep interval/pending wait を破棄する。
8. HLS lifecycle snackbar は `ストリーム開始に失敗`、`ストリーム id 取得に失敗`、`ストリーム停止に失敗` を維持する。`ストリーム停止に失敗` は unmount 中の stop 失敗で出るため snackbar host が残らず、`unittest/imp` の HLS controller test が検証する。
9. WebM/MP4 recorded streaming と live WebM/MP4 は direct stream response を `<video>` に渡し、frontend は start/keep/stop API を呼ばない。
10. WebM/MP4 direct stream は backend が HTTP request close で keep/stop を管理する。
11. recorded WebM/MP4 の out-of-range seek は `ss` 付き URL rebuild で restart し、playback rate と paused/playing state を復元する。
12. live M2TS-LL は mpegts.js の MSE live playback support を必要とし、dialog preflight 未対応時は `再生に対応していません`、player 内未対応時は `非対応ブラウザーです。`、video element 欠落時は `video 要素がありません。` を表示する。video element 欠落は `PlaybackVideoElement` が常に `video` を描画するため画面からは到達しない防御的分岐で、`unittest/imp` が readiness 関数を直接呼んで検証する。
13. in-progress recording の recorded streaming では、duration が確定しない間も `/videos/:videoFileId/duration` の取得値に取得後経過秒を加えた推定総尺を使い、synthetic 1 秒 timeupdate ごとに current time / duration display と seek max を更新する。録画中の time display が `00:00/10:00` などの固定総尺で止まり続ける状態を禁止する。
14. live M2TS-LL は origin を含む absolute media URL を mpegts.js に渡す。sub directory 配下で動作する場合も `/api/streams/live/:channelId/m2tsll?mode=<mode>` を origin + sub directory で解決し、relative URL のまま渡してはならない。
15. HLS の playlist が複数の画質を持つとき、hls.js が回線の速さに合わせて画質を選ぶ。再生を始める画質は、前回の HLS 再生で測った回線の速さ（`localStorage` の key `HlsBandwidthEstimate`、bit/s）から選び、記録が無ければ 5 Mbps とみなす。速さは fragment を読み込むたびに保存する。最初の fragment の読み込みが遅くて打ち切られたときは、最低の画質から始める。
16. hls.js は fragment を最後まで受け取ってから再生へ回す（`progressive` を使わない）。`progressive` では fragment を届いた分ずつ渡すため、先頭のキーフレームが最初に渡す分に収まらないと、hls.js はキーフレームが欠けているとみなして直前の fragment を読み直し、seek と画質の切り替えのたびに fragment 1 つ分を余計に待たせる。録画の HLS は 180 秒先まで（最大 200MB）読み込み、再生済みの部分は 90 秒まで残す。server は録画の playlist を変換しながら書き足すため、playlist の先頭（`startPosition: 0`）から再生を始める。
17. 録画の HLS の playlist は、変換の間 `#EXT-X-ENDLIST` を持たない。hls.js はこの playlist を `#EXT-X-TARGETDURATION` の秒数ごとにしか読み直さず、録画の fragment は元の録画のキーフレームの間隔（約 8.5 秒）で区切られるため、変換済みの fragment があっても、次に読み直すまで読み込めない。EPGStation フロントエンドは、`#EXT-X-ENDLIST` を持たない録画の playlist の `#EXT-X-TARGETDURATION` を 2 として hls.js に渡し、約 2 秒ごと（playlist が伸びなかったときは約 1 秒後）に読み直させる。
18. HLS の stream が ready になると、EPGStation フロントエンドは master playlist を読み、読み終えたらすぐに、その中の画質ごとの playlist（`#EXT-X-STREAM-INF` の URI）をまとめて読み始める。hls.js が master playlist と画質の playlist を読みに行くときは、先に読んだ内容（読み終える前なら読み終えるのを待って）を渡し、同じ playlist を server から読み直さない。hls.js は master playlist を読み終えてから画質の playlist を読みに行くため、hls.js の準備と並べて読んでおくと、最初の fragment を読み始めるまでの往復が減る。iPhone・iPad で音声だけの variant を探すために読む master playlist も、この先に読んだものを使う。先に読んだ内容は 1 回だけ渡し、15 秒たっても渡さなかったものは捨てる。先に読めなかった playlist は、hls.js が自分で読む。
19. HLS の stream が ready になった後に keep が失敗したとき、EPGStation フロントエンドは 1 秒ごとに `/api/streams` を読んで、stream が server に残っているかを確かめる。残っていれば keep を送って元の間隔に戻り、`/api/streams` を読めない間（圏外など）は確かめ続ける。server は keep が 15 秒届かない stream を止めるため、圏外が続くと、戻ったときには stream が無く、playlist と fragment を読めないまま映像が止まる。stream が無ければ、recorded streaming は今の再生位置（`ss`）から、live は同じ URL で stream を開き直し、3 と同じく playback rate と paused/playing state を維持する。
20. live HLS を hls.js で再生するとき、EPGStation フロントエンドは、playlist の最後（`LevelDetails.edge`）が 6 秒に届くまで `<video>` の再生を始めない（hls.js は読み込みを続ける）。始めたばかりの stream では fragment が 1 つしかなく、最新の fragment のすぐ後ろを再生すると、fragment が少し遅れて届くだけで止まるためである。20 秒待っても届かないときは再生を始める。録画（recorded HLS）は待たない。

### 要求 4: subtitle と player setting

**目的:** ユーザーとして、subtitle/player setting が route 間で一貫して反映されてほしい。

#### 受け入れ条件

1. HLS と live M2TS-LL の subtitle 表示を扱うとき、EPGStation フロントエンドは `VideoPlayerSetting` と `isForceEnableSubtitleStroke` を参照する。
1a. live M2TS-LL の ARIB 字幕は caption（data_identifier `0x80`、PES `stream_id` `0xbd`）と字幕スーパー / superimpose（data_identifier `0x81`、PES `stream_id` `0xbf`）を独立した aribb24 decoder（Feeder + Renderer の組）で受信・描画する。単一の decoder に両方の PES を渡してはならない。aribb24.js 2.x の Feeder は既定で `recieve.type: 'Caption'` のデータしか採用せず、superimpose データグループは黙って破棄するため、EPGStation フロントエンドは caption 用（既定 `recieve.type`）と superimpose 用（`recieve.type: 'Superimpose'`）を別々に mount し、`PES_PRIVATE_DATA_ARRIVED` の `stream_id` で振り分ける。
2. direct Normal playback と WebM/MP4 direct stream では、EPGStation フロントエンドは HLS/mpegts subtitle renderer (aribb24) を追加しない。subtitle button の表示可否は video の native text track が存在するかどうかで決め、`VideoPlayerSetting.isShowSubtitle` の値は表示可否に影響しない。
3. Picture-in-Picture が browser API として利用可能なとき、EPGStation フロントエンドは player control に表示できる。
4. HLS と M2TS-LL の aribb24 option は `isForceEnableSubtitleStroke` を参照し、subtitle が有効な場合の表示状態は `VideoPlayerSetting.isShowSubtitle` に保存・復元する。player は subtitle を無効にしている（12）。
4a. aribb24 の subtitle 表示を off から on にしたとき、EPGStation フロントエンドは、再生（video の `play`）が off の間に始まった場合も含めて、on にした時点から字幕を描画する。aribb24.js 2.x の `Controller` は、非表示の間に `play` で登録した描画 loop が止まった後も loop を登録済みとして扱い、`show()` だけでは描画を再開しない。このため、on にするときは各 `Controller` の `hide()` で描画 loop の状態を戻してから `show()` を呼ぶ。
5. shared player controls は live ではなく、かつ duration > 0 の時だけ seek/speed controls を表示し、mobile/iPadOS では volume slider を非表示にする。live 再生中は media element が duration に 0 以外の値を報告していても、それを根拠に seek/speed controls を表示しない。live HLS の seek controls は 10a に従う。
6. keyboard shortcuts、fullscreen fallback、`video.play()` failure は snackbar なしで log only、decode/network error overlay は追加しない挙動を維持する。
6a. player 上の keyboard shortcut は `Space`（再生/一時停止 toggle）、`k`（`Space` と同じ再生/一時停止 toggle）、`m`（mute toggle）、`f`（fullscreen toggle）、`ArrowLeft` / `ArrowRight`（live ではなく、かつ `duration > 0` の場合と、live HLS の巻き戻し範囲（10a）がある場合だけ 10 秒戻る/進む）を持つ。それ以外の live 再生中は `duration` の報告値に関わらずこの shortcut を無効にする。
6b. fullscreen toggle は iPhone（iPad を除く）では container の `Element.requestFullscreen` も `HTMLVideoElement.webkitEnterFullscreen`（video 要素自身の native fullscreen）も呼ばず、常に CSS で画面全体を覆う非 native fallback 状態にする。iPhone Safari の `Element.requestFullscreen()` は container 上でも呼び出せて promise が resolve し `document.fullscreenElement` も設定されるが、実際の描画は fullscreen 化前の小さい box のまま拡大されない（`!important` で 100vw/100vh を強制しても描画は変わらず、CSS では解決できない）。promise の resolve/reject だけでは判別できないため、`typeof container.requestFullscreen === 'function'` という機能検知ではなく端末判定（iPad を除く iPhone/iPod の user agent）で分岐する。native video fullscreen は、端末の画面の向きのロックが有効なとき縦向きのまま全画面になり、Web 側から横向きにできない（6e）。CSS fallback は EPGStation 独自 UI を保ち、6e の回転で横向きに表示できるため、iPhone はこれを使う。iPad Safari の container fullscreen は描画の問題を持たないため、iPad は container の `requestFullscreen` を使う。iPhone・iPad 以外の環境で container の `requestFullscreen` 自体が存在しない場合（`typeof requestFullscreen !== 'function'`）は `webkitEnterFullscreen` へ fallback し、それも利用できない場合だけ CSS で画面全体を覆う非 native fallback 状態にする。一方、container の `requestFullscreen` は存在するが呼び出しが reject した場合は `webkitEnterFullscreen` へ fallback せず、直接 CSS の非 native fallback 状態にする（reject 時に native video fullscreen へ切り替えると、Apple 標準の video player UI になり、録画 HLS のシーク範囲が encode 済み範囲に制限され、PiP button も効かなくなる。呼び出せる API 自体は存在するのに1回 reject しただけでは「container fullscreen が本当に使えない」とは言えず、EPGStation 独自 UI・全範囲シーク・PiP を失う方が実害が大きいため、iPhone 以外はこの場合 native fullscreen を試みない）。native video fullscreen 中の fullscreen 状態は `webkitbeginfullscreen` / `webkitendfullscreen` event から同期し、終了操作は `video.webkitDisplayingFullscreen` が真の間 `video.webkitExitFullscreen()` を呼ぶ（`document.exitFullscreen()` ではない）。この分岐は M2TS-LL（ManagedMediaSource 経由の mpegts.js）を含むすべての media source 種別で同じに扱う。
6c. iPad で container の `Element.requestFullscreen` が存在しない場合（`typeof requestFullscreen !== 'function'`）、`HTMLVideoElement.webkitEnterFullscreen`（native video fullscreen）へは fallback せず、直接 CSS の非 native fallback 状態にする。iOS のホーム画面に追加した PWA（standalone display-mode）では、同じ端末の Safari タブと異なり `Element.requestFullscreen` 自体が存在しない、または動作しないことがある。この状態で native video fullscreen へ進むと、6b と同じ理由（Apple 標準 UI になり録画 HLS のシーク範囲がエンコード済み範囲に制限され PiP button も効かなくなる）で EPGStation 独自 UI を失うため、iPad はこの分岐でも防御的に CSS fallback を使い EPGStation 独自 UI を維持する。container の `requestFullscreen` が存在するのに reject する場合は既存の 6b の分岐（CSS fallback）がそのまま適用される。
6d. 6c の CSS fallback 状態（`.playerContainer[data-fullscreen-fallback='true']`）は `position: fixed` の box を `--app-viewport-height`（App Shell が `window.visualViewport.height ?? window.innerHeight` から実測し、`resize` / `orientationchange` / `visualViewport` の `resize`・`scroll` で更新する CSS 変数。`.kiro/specs/frontend-app-shell/design.md` 参照）で高さを決め、値が未設定な環境向けの fallback として `100vh` を残す。raw `100vh` を直接使わない理由: iPad の standalone PWA（ホーム画面に追加した状態）では、全画面にした直後に、シークバーより下の bottom controls（fullscreen 終了・字幕切替を含む）が画面外に出て操作できなくなることがある。standalone PWA では viewport の実測値が、回転などの実際の geometry 変化があるまで更新されないことがあり（landscape → portrait → landscape のように回転させて元の向きに戻すと直る）、フルスクリーンに入った時点の高さの実測値（またはそれを基にした CSS 値）が古いまま使われるためである。このため、CSS fallback の高さは `100vh` ではなく App Shell が実測し続けている `--app-viewport-height` を使い、かつ CSS fallback へ入る/出るタイミング（`isFullscreenFallback` の切り替え）でも明示的に再実測する（`usePlaybackFullscreen.ts` が `useFixedShellViewport.ts` の `syncViewportHeightVariable()` を呼ぶ）。
6e. iPhone・iPad（`detectIPhonePlatform` / `detectIPadPlatform`）では、fullscreen 状態（container fullscreen と CSS の非 native fallback のどちらでも）の間 viewport が縦長（`orientation: portrait`）なら、player container を横長の大きさ（幅 = viewport の高さ `--app-viewport-height`、値が未設定な環境では `100vh`。高さ = viewport の幅 `100vw`）で viewport の左上に配置し、左上を中心に時計回りへ 90 度回転させて viewport 全体を覆う（`.playerContainer[data-force-landscape='true']`）。回転中は、container の右端が端末の下端（iOS のホームへ戻る・アプリを切り替える gesture の領域）に、左端が端末の上端に当たるため、bottom controls と speed controls を右端から 60px、bottom controls を左端から 24px 離す。回転の向きは、端末の左側を下にして横向きに持ったとき映像が正立する向き（YouTube の全画面と同じ向き）とする。iOS / iPadOS Safari は standalone PWA を含め `screen.orientation.lock()` を提供せず、端末の画面の向きのロックが有効な間は fullscreen でも viewport が縦長のままになるため、CSS の回転で横向きに表示する。viewport が横長（端末の向きのロックが無効で、端末を横向きにした状態）のときは回転しない。iPhone・iPad 以外では回転しない。
7. player surface、subtitle overlay、shared controls は desktop / mobile のどちらでも互いに重ならず、subtitle stroke setting の切替で controls の位置を変えない。layout geometry なので visual test が検証する。
8. player surface は 16:9 の黒背景を維持し、読み込み中は player 中央に loading indicator を表示する。loading 表示は controls と media source placeholder の有無に依存して layout size を変えない。
8a. direct stream playback と HLS playback の loading indicator は media element readiness に基づいて解除する。WebM/MP4 direct stream と HLS は `loadeddata`、`loadedmetadata`、`canplay`、`durationchange`、`play`、または `playing` のいずれかで解除できる。live M2TS-LL は mpegts.js が `play` / `playing` / `durationchange` / `loadedmetadata` を media data 表示前に発火し得るため、それらだけでは解除してはならず、`loadeddata` または `canplay` まで loading indicator と textless spinner だけを表示し、center/bottom controls を出してはならない。HLS stream lifecycle の `ready` は playlist URL が決まっただけであり、media が再生準備完了になった根拠として loading を解除してはならない。autoplay が成功して `play` / `playing` が発火しているのに loading が残り続ける状態も、M2TS-LL 以外では禁止する。recorded TS direct playback の canplay 到達まで controls を抑止する gate は HLS へ適用しない。`fileType=ts` の recorded HLS でも HLS media event により loading が解除されること。
9. bottom control は seek bar、play/pause button、volume button、volume slider、current time / duration、subtitle button、Picture-in-Picture button、fullscreen button を同一 overlay 内に表示する。play/pause と fullscreen は再生状態または fullscreen 状態に応じて icon を切り替える。
10. live の場合（10a の巻き戻し範囲がある間を除く）、または live ではなく duration 未確定で `duration === 0` の場合、seek bar は表示しても操作不能とし、time display は 初期表示として `--:--/--:--` を使う。live、または duration が有限の正の値でない間は常に `--:--/--:--` を表示する。fast seek controls と playback speed controls は表示しない。live 判定は media element が報告する `duration` の値（0 以外を含む）に依存せず、再生対象が live stream であること自体で決まる。
10a. live HLS では、playlist に残っている範囲（巻き戻し範囲）の中を seek できる。範囲の始点は、hls.js で再生しているときは playlist の先頭 fragment の開始位置、browser の native HLS で再生しているときは `video.seekable` の始点とする。古い fragment の削除が始まった後（hls.js では先頭 fragment の番号が 0 でない、native HLS では始点が 0 でない）は、先頭の fragment も間もなく削除されるため、hls.js では target duration、native HLS では 3 秒を始点に足す。終点は、hls.js では `liveSyncPosition`、native HLS では `video.seekable` の終点とする（playlist の末尾まで進めると次の fragment を待って停止するため）。ただし再生位置がこれより先まで進んだ場合は、そこから実時間で進めた位置を終点とする（再生開始の直後は、`liveSyncPosition` が実際の再生位置より遅れるため）。data 待ちで再生が止まったら、この位置は再生位置から取り直す。範囲は再生中も一時停止中も 1 秒以内の間隔で更新する。playlist は fragment 単位で段階的に進むため、終点は実時間に合わせて進め、取得した値と 4 秒を超えて離れたときだけ取得した値に合わせる。範囲の長さは、古い fragment の削除が始まった後は取得した範囲より 5 秒短くし、取得した範囲が伸びる間は連続的に伸ばす。playlist が上限に達して fragment が入れ替わる間は、取得した範囲が fragment 1 個分だけ伸び縮みしても長さを変えない。長さが 5 秒に満たない間は範囲が無いものとして扱い、seek bar は操作不能のままつまみを右端に置く。範囲がある間は、seek bar を終点からの遅れ（最新が右端）で操作可能にし、再生位置の遅れが 5 秒未満の間はつまみを右端に置く。drag 中のつまみは範囲の更新で動かさず、commit した時点の終点を基準に移動する。10 秒 / 30 秒の戻る・進む button を表示し、time display に範囲内の位置と範囲の長さを表示する。seek 先は範囲内に収める。再生位置が終点より 5 秒以上遅れている間だけ `最新に戻る` button を表示し、押すと終点へ移動して再生する。playback speed controls は表示しない。範囲が取得できない間と、HLS 以外の live stream では 10 に従う。
10b. seek bar の drag 中（preview 中）は、controls の自動非表示の時間が過ぎても操作部分を表示し続ける。drag が browser に取り消された場合（`pointercancel` / `touchcancel`）と、loading などで操作部分が取り除かれた場合は preview を破棄し、つまみを再生位置に戻す。戻る・進む button と `最新に戻る` button は、残っている preview を破棄してから移動する。
10d. seek bar の 1 回の操作で seek は 1 回だけ行う。1 回の drag の終わりは複数の event（`pointerup`、`touchend`、`mouseup`、`blur`）で届くため、preview 中の値がある最初の event だけを commit とし、preview 中の値が無い event では seek しない。
10c. hls.js で再生しているときは、再生が止まったまま戻らない状態を自動で解消する。再生中（一時停止、seek 中、page が hidden の間を除く）に再生位置が 3 秒進まない場合、位置より先に 1 秒以上の data があれば位置を 0.1 秒進め、data が途切れていてその先に別の data があれば、その先頭へ移動する。それでもさらに 3 秒進まない場合は、hls.js の `recoverMediaError()` で player の media を作り直し、同じ位置から再生する。hls.js が fatal error を通知した場合も、media error は `recoverMediaError()`、network error は `startLoad()` で再開する。同じ fragment の media error が 3 回続くか、fragment の error が fatal になった場合は、読み込みを止めて（hls.js は壊れた fragment を際限なく読み直す）手元の data を再生し、残りが 1 秒を切ったらその fragment の終わりまで飛ばして読み込みを再開する。作り直しと再開は 5 秒以上の間隔を空ける。data が無いだけの場合は到着を待つ。hls.js の error と復帰の操作は、再生位置、残りの data の長さ、playlist の末尾までの長さとともに console に警告として出力する。同じ fragment の同じ error は 1 回だけ出力する。
11. volume button は volume が `0` のとき mute icon、`0 < volume <= 0.4` のとき medium icon、`volume > 0.4` のとき high icon を表示する。mobile/iPadOS または 420px 以下の narrow viewport では volume slider を非表示にし、volume button は維持する。
12. player は subtitle を無効にし（`PlaybackShell.tsx` の `IS_SUBTITLE_ENABLED = false`）、video text track や ARIB 字幕の有無、保存済みの `VideoPlayerSetting.isShowSubtitle` に関わらず、subtitle button も subtitle も表示しない。`IS_SUBTITLE_ENABLED` を `true` にした場合は、subtitle button を video text track または ARIB 字幕 renderer がある場合だけ表示し、subtitle 非表示状態では disabled 表現を持たせる。
13. Picture-in-Picture button は browser の Picture-in-Picture API が利用可能な場合だけ表示し、非対応環境では button 自体を表示しない。
13a. Picture-in-Picture の利用可否判定は、対象の `HTMLVideoElement` が `webkitSupportsPresentationMode` を持つ場合はそれを優先し、持たない場合だけ `document.pictureInPictureEnabled` にフォールバックする（`detectPictureInPictureEnabled(video)`）。`webkitSupportsPresentationMode('picture-in-picture')` は video が src 未設定・読み込み前の間は `false` を返し、`loadedmetadata`（`videoWidth` が確定した時点）以降に実際の対応状況を反映する値へ変わる。この判定は video 要素が mount された時点で一度だけ行ってはならず、`loadedmetadata` の後に評価し、media が入れ替わったとき（`emptied` / `loadstart`）は再評価する。一度だけ mount 時に評価する実装は、読み込み前に固定された `false` によって Safari タブでも PiP button が出なくなるため採らない。iOS/iPadOS のホーム画面に追加した PWA（standalone display-mode）では、`document.pictureInPictureEnabled` が `true` を返すにもかかわらず `requestPictureInPicture()` が機能しない既知の WebKit の問題がある（WebKit Bugzilla #303885）。`webkitSupportsPresentationMode` の方が正しく `false` を返すため、前者より優先する。
14. center control は play/pause button を中央に表示し、live ではなく、かつ `duration > 0` の場合と、live HLS の巻き戻し範囲（10a）がある場合だけ 30 秒戻る、10 秒戻る、10 秒進む、30 秒進む button を左右に表示する。各 seek action は 0 秒未満または duration 超過（live HLS では巻き戻し範囲の外）へ飛ばない。それ以外の live 再生中はこれらの button を表示しない。
15. playback speed controls は live ではなく、かつ `duration > 0` の場合だけ player 右側中央に表示し、playback rate の `XN.N` 表示、0.1 刻みの speed up/down、1.0 reset を提供する。user-visible 配置は右側中央とする。420px 以下の narrow viewport、live 再生中、duration zero では表示しない。playback rate は 0.1 倍から 10 倍の範囲に clamp する。
16. mouse pointer が player control wrap 上で移動したとき、再生中の非 Android 環境では controls と cursor を表示する。control wrap 背景上で 3000ms 移動がない場合は controls と cursor を非表示にし、mouseleave でも再生中は controls を非表示にする。paused 状態では controls を表示し、cursor を隠さない。
16a. Android / coarse pointer 環境では、loading 中でない場合だけ player 背景または control 外周の tap で controls 表示を toggle する。loading 中は loading indicator と textless spinner だけを表示し、center/bottom controls を表示してはならない。button、slider、menu などの interactive control 上の tap は control 操作だけを行い、controls 表示 toggle に伝播させない。再生中は、tap で表示してから、または最後に interactive control に触れて離してから 3000ms 後に controls を非表示にする。paused 状態では表示し続ける。
17. `/recorded/watch` と `/recorded/streaming/:videoFileId` の recorded info card は App Shell dark theme token を継承し、dark theme で white card surface、black primary text、black description text を残してはならない。描画色なので E2E の dark theme test が検証する。
18. player setting restore で localStorage access が例外を投げた場合、EPGStation フロントエンドは player 描画を継続する。
19. mobile で fullscreen 化に成功したとき、EPGStation フロントエンドは screen orientation lock API が利用可能な場合 landscape へ lock し、bottom control の外側に回転 button を表示する。lock API が利用できない場合は回転 button を表示せず、fullscreen 中に lock API が利用可能になった場合は回転 button を表示する。mobile 以外では回転 button を表示しない。

### 要求 5: recorded streaming の再生契約

**目的:** recorded streaming の再生・seek・字幕契約を定める。

#### 受け入れ条件

1. playback page へ遷移したとき、EPGStation フロントエンドは  `<video autoplay playsinline>` を使い、音声を mute しない。
2. recorded WebM/MP4 streaming は `GET /videos/:videoFileId/duration` の総尺を seek bar と time display に使い、現在読み込まれている encoded segment の duration だけを上限にしない。総尺の取得に失敗した場合は `動画長の取得に失敗` を snackbar で通知し、media の duration へ fallback して再生を続ける。
3. recorded WebM/MP4 streaming で現在 segment 外へ seek したとき、EPGStation フロントエンドは `ss=<absoluteSeconds>` 付き stream URL に rebuild し、playback rate と paused/playing state を復元する。
4. recorded HLS streaming の seek bar 操作では、drag/input 中は user-visible current time 表示だけを更新し、stream start URL の `ss` 更新や HLS lifecycle 再開始を発火しない。pointer/touch/mouse/key/blur による seek commit 時に、目標時刻が現在 segment 内なら `video.currentTime` を相対秒へ更新し、現在 segment 外なら stream start URL の `ss` を絶対秒へ更新して lifecycle を再開始し、manifest ready 後に autoplay を試行する。
5. recorded HLS streaming は ARIB 字幕 renderer を mount し、`VideoPlayerSetting.isShowSubtitle` と `isForceEnableSubtitleStroke` を live HLS/live M2TS-LL と同じ契約で反映する。recorded WebM/MP4 streaming は direct stream として扱い、ARIB 字幕 renderer は mount しないが、video に native text track が存在する場合は subtitle button の表示対象とする。subtitle button と subtitle の表示は要求 4 の 12 に従う。
6. recorded streaming の current time は `activeBaseSeekSeconds`（segment の開始秒）と `video.currentTime` の和 として扱い、segment restart 中も user-visible seek position は絶対再生位置を維持する。

### 要求 6: iPhone・iPad のバックグラウンド再生

**目的:** ユーザーとして、画面のロック中や他のアプリの使用中も、録画と live HLS の音声を聞き続けたい。

#### 受け入れ条件

1. iPhone・iPad（`detectIPhonePlatform` / `detectIPadPlatform`）で、recorded direct（`direct-video`）、recorded HLS、hls.js で再生する live HLS を再生するとき、EPGStation フロントエンドは `<audio>`（音声要素）で音声を鳴らし、`<video>` は mute して音声要素と同じ位置を再生させる。iOS は `<video>` を mute の有無に関わらず background で停止し、`<audio>` は停止しない。音声要素の URL は `<video>` と同じ media URL とする。ただし `/videos/:videoFileId` の再生では `GET /videos/:videoFileId/audio`（音声だけの MP4）とし、これが error になった場合と準備が終わらない場合（design.md の期限）は `<video>` と同じ media URL に替える。HLS の playlist が複数の画質と音声だけの variant を持つときは、音声だけの variant の playlist とし、error になった場合は同じく `<video>` と同じ media URL に替える。対象外の platform と再生方式（WebM/MP4 streaming、live M2TS-LL、native HLS の live）では、音声要素を作らず `<video>` で音声を鳴らす。
2. 音声要素で再生している間、再生/一時停止の表示、current time、volume は音声要素の状態を、mute は user の選択を表す。9 の音合わせのために音声要素を無音にしている間は mute と表示せず、current time は `<video>` の位置（seek が終わるまでは seek 先）を表す。page が hidden の間に `<video>` が止まっても、一時停止と見なさない。
3. page が hidden になったとき、EPGStation フロントエンドは音声要素を止めずに `<video>` だけを一時停止する（Picture-in-Picture 中を除く）。音声要素が 9 の音合わせの途中で無音の場合は、その場で `<video>` の位置（seek が終わっていなければ seek 先）から鳴らす。iOS は page を hidden にする前に `<video>` を止めるため、無音の間に `<video>` が止められたときも同じように直ちに鳴らす。visible に戻ったとき、`<video>` を音声要素の位置より seek に掛かる時間だけ先へ seek し、音声要素が再生中の場合だけ再生する。
4. recorded HLS と hls.js で再生する live HLS では、`<video>` を音声要素に追従させる。再生中の `<video>` が再生できる状態でないまま 1 秒続いたら（data 待ち）、音声要素を一時停止し、`<video>` が再生できる状態に戻ったら再生する。`<video>` は一時停止しない。回線が途切れたときに音声要素だけが読み込み済みの分を鳴らし続けると、映像とのずれが広がり続けるためである。page が hidden になったとき、user が一時停止または seek したときは、待たずに音声要素の扱いを元に戻す。iOS は `<video>` の再生速度を変えるたびに映像を約 0.25 秒、seek ではそれ以上止めるため、映像と音声のずれの補正は回数を最小にする。ずれは、`<video>` の `currentTime` ではなく、画面に出ている映像の位置で測る。iOS は hls.js の映像を `currentTime` より遅れて画面に出すためである。画面に出ている映像の位置は、`requestVideoFrameCallback` が渡す、表示するフレームの時刻（`mediaTime`）と表示する時刻（`expectedDisplayTime`）から求め、0.5 秒より新しいフレームが無いときは `currentTime` を使う。`<video>` を seek して直すときは、`currentTime` と画面に出ている映像の位置の差だけ先へ seek する。ずれは 0.1 秒以内に保つ。再生の開始、再開、seek、補正の後は 1 秒待ってからずれを測り、0.08 秒を超えるずれが 1 秒続いたら直す（1 回だけの測定の揺れでは直さない）。0.08 秒以下なら何もしない。映像の遅れが 1 秒以下なら再生速度を 15% 上げ、速度を戻すときに止まる時間の分だけ先に進んだところで 1 回だけ戻す。速度を上げて止まる時間が過ぎてから、0.5 秒後から 2 秒以上たっても、その間に速度で縮むはずの遅れの半分も縮まないときは、速度を戻して seek で直す。iOS は速度の変更を反映しないことがあるためである。ただし、user の seek、画質の切り替え（要求 8 の 6）、background からの復帰の後 10 秒の間は、0.25 秒を超えるずれを seek で直す。この間は `<video>` が data 待ちで止まりやすく、速度で直すと 0.5 秒の遅れに約 5 秒かかり、その間ずれた音が聞こえ続けるためである。1 秒を超える遅れは、seek に掛かる時間の分だけ先へ `<video>` を seek して直す。映像が進んでいる場合は、その時間だけ `<video>` を一時停止する（3 秒を超える場合は seek する）。止まる時間は補正後に残ったずれから学習する。速度と一時停止による補正の間隔は 2 秒以上とする。補正の後にずれが 0.08 秒以内に収まらなかったときは次の間隔を 2 倍（最大 10 秒）に延ばし、収まったとき、user の seek、画質の切り替え（要求 8 の 6）または background からの復帰で 2 秒に戻す。seek で直すずれは、この間隔を待たずに直す。画質の切り替えなどで `<video>` だけが数秒止まると、ずれが数秒になるためである。seek で直す間隔は 2 秒以上とし、seek で直すたびに 2 倍（最大 60 秒）に延ばし、ずれが 0.08 秒以内に 1 秒収まったとき、user の seek、画質の切り替え、background からの復帰で 2 秒に戻す。音声要素の速度と位置は、ずれの補正のためには変えない。音声要素が data 待ちの間は `<video>` を止める。ただし、再生中に user が seek したとき（`<video>` を表示している間）は、音声要素を無音にして `<video>` と同時に seek 先へ動かす。`<video>` が再生できる状態になって位置が進み始めたら、`<video>` を一時停止し、音声要素を `<video>` の位置へ seek する。音声要素が再生できる状態になったら、音を戻して `<video>` を再生する。`<video>` が data を読み込む間も音声要素は進むため、そのまま鳴らすと、`<video>` が進み始めた時点で音がずれているためである。`<video>` が 5 秒たっても進まないとき、音声要素が 3 秒たっても再生できる状態にならないとき、一時停止されたときは、待たずに音を戻す。user が mute している間は音を戻さない。
5. live HLS では、hls.js と音声要素の時刻の起点が異なるため、playlist の `EXT-X-PROGRAM-DATE-TIME` で両者の時刻を対応させる。playlist に `EXT-X-PROGRAM-DATE-TIME` が無い場合は 6 に従う。iPhone の Safari は音声要素の時刻 0 の日時（`getStartDate()`）を 1 秒単位に丸めて返すので、ミリ秒が 0 の日時は、音声の playlist の `EXT-X-PROGRAM-DATE-TIME` のうち 0.5 秒以内のものに合わせ直す（音声の fragment は 2 秒ごとなので 1 つに決まる）。音声の playlist を読み終えるまでは時刻の差を不明とし、0.5 秒以内のものが無いときは丸めた日時をそのまま使う。recorded は両者の起点が同じものとして扱う。recorded HLS と live HLS の最初の再生では、音声要素を `<video>` の位置に（live HLS は時刻を対応させてから）合わせてから再生する。
6. 音声要素の error、recorded direct で音声の準備が終わらない場合（design.md の期限）、または 5 の対応付けができない場合（音声要素が再生を始めてから 5 秒たっても時刻が分からない場合を含む。音声の URL を替えても変わらないため、URL は替えない）、EPGStation フロントエンドはその media URL では音声要素を使うのをやめ、`<video>` の mute を元に戻して `<video>` だけで再生する。
7. 音声要素の `play()` が拒否された場合（autoplay の制限）、`<video>` も一時停止し、一時停止中として controls を表示する。音声の無い映像だけを再生し続けてはならない。
8. 音声要素で再生している間、Media Session に番組名（title）と channel 名（artist）、再生状態、`play` / `pause` / `seekbackward` / `seekforward`（既定 10 秒）を登録する。seek できない間は seek の操作を登録しない。live ではなく、かつ総尺が確定している場合は `seekto` と再生位置も登録する。再生を終えたら登録を消す。
9. recorded direct では、iOS が再生速度を変えるたびに要素を約 0.3 秒止めるため、映像と音声を合わせる目的で再生速度を変えない。visible で再生中の `<video>` も動かさず、次のとおり音声要素の seek で合わせる。
    - 再生の開始: 最初の frame が出たら `<video>` を止め、音声要素をその位置の 0.4 秒前から鳴らし、音声がその frame の時刻に達したら `<video>` を再生する。一時停止からの再開も同じく、音声を先に鳴らして `<video>` を合わせる。
    - 再生中の seek: 音声要素を無音にし、`<video>` と同時に音声要素も seek 先へ動かして読み込ませる。`<video>` の frame が seek 先で進み始め、音声要素も再生できる状態になったら（最長 5 秒待つ）、音声要素を `<video>` の位置より少し先へ seek して鳴らす。`<video>` が data 待ちで止まったときも、無音にして同じ手順で鳴らし直す。`<video>` に再生できる data が無い間は鳴らさない。iOS は data 待ちを `waiting` で通知しないことがあるため、再生中の `<video>` の位置が進まない状態が 0.2 秒（再生できる data がある場合は 1 秒）続いたときも data 待ちとして扱う。
    - 測定: iOS が返す位置は合わせた直後に 0.1〜0.2 秒動くため、2.5 秒後にずれを測る。先へずらす時間は、測ったずれから学習する。合わせた位置の音声が読み込み済みでなかった場合は、読み込みの時間を含むため学習しない。学習した時間は端末ごとの値なので browser の `localStorage`（key `CompanionAudioLeads`）に保存し、次の起動でも使う。保存できない場合と範囲外の値は、既定値から学習し直す。0.6 秒を超えるずれは data 待ちなどによるものとして学習しない。0.15 秒（開始時は 0.25 秒）を超えていれば 1 回だけ、0.6 秒を超えていれば 3 回まで合わせ直す。
    - 再生が続く間は 1 秒ごとにずれを測り、0.3 秒を超える状態が 3 秒続いたら合わせ直す。この合わせ直しの間隔は 10 秒以上とし、そのたびに 2 倍（最大 60 秒）に延ばし、seek で 10 秒に戻す。
10. recorded direct を音声要素で再生している間に seek が続けて要求されたとき（前の要求から 0.5 秒以内、または前の seek 先で映像が動き始める前）、EPGStation フロントエンドは要求ごとに `<video>` を seek せず、最後の要求から 0.3 秒たち、かつ前の seek が終わってから、最後の位置へ 1 回だけ seek する。前の seek が 6 秒終わらない場合は待たない。iOS は seek の読み込み中に次の seek を始めると、映像を数秒以上止めるためである。current time の表示は要求ごとに進める。一時停止中と hidden の間はまとめずに seek する。
11. recorded direct を音声要素で再生している間に、再生の開始、seek、data 待ちで映像が 0.7 秒以上進まないとき、EPGStation フロントエンドは loading indicator を表示し、映像が進み始めたら消す。controls はこの表示で隠さない。
12. 音声要素で再生している間は `<video>` が mute のため、iOS は動画の再生中と見なさず、自動ロックの時間で画面を暗くする。EPGStation フロントエンドは、再生中かつ page が visible の間、Screen Wake Lock で画面の点灯を保つ。一時停止、再生画面を離れたとき、page が hidden のときは解放し、visible に戻ったら取り直す。user 操作が無いことを理由に拒否された場合は、次の user 操作で取り直す。Screen Wake Lock は secure context（HTTPS）だけで使えるため、使えない環境では何もせず、再生を妨げない。
13. 音声要素で再生している間（recorded HLS、live HLS、recorded direct）、EPGStation フロントエンドは、歯車の設定の `音の遅れ`（要求 8 の 7）で選んだ秒数だけ `<video>` を音声要素より遅らせて合わせる。Bluetooth のヘッドホンなどは音を 0.1〜0.3 秒ほど遅れて鳴らし、iOS は同じ要素の映像と音なら映像もその分遅らせるが、mute した `<video>` と別の音声要素では遅らせないためである。4・5・9〜11 の合わせる位置とずれの測定、2 の current time は、音声要素の位置からこの秒数を引いた位置（音が聞こえる位置）を使う。選んだ値は browser の `localStorage`（key `CompanionAudioOutputDelay`、秒）に保存して次の再生でも使い、保存できない場合と選べる値以外は 0 とする。再生中に値を変えたときは、今の位置へ seek して合わせ直す。

### 要求 7: 録画の続きからの再生

**目的:** ユーザーとして、アプリを終了した後でも、録画を前回見ていた位置から見たい。

#### 受け入れ条件

1. 録画（recorded direct と recorded streaming）の再生中、EPGStation フロントエンドは video file ごとの再生位置を browser の `localStorage`（key `RecordedPlaybackPositions`）に保存する。保存は、再生位置が前の保存から 5 秒以上動いたとき（seek を含む）、一時停止したとき、page が hidden になったとき、`pagehide` のとき、再生画面を離れたときに行う。iOS は app の終了を通知しないことがあるため、再生中の保存だけで失う範囲を 5 秒程度に収める。バックグラウンド再生中は音声要素の位置を保存する。
2. 再生を始めてから位置が 1 秒を超えて動くまでと、seek bar の drag 中は保存しない。live は保存しない。
3. 再生位置が 30 秒未満の場合、または総尺が確定していて残りが 60 秒未満の場合は、保存済みの位置を消す。録画中の番組は総尺が伸びるため、残り時間では消さない。保存は 200 件までとし、超えた分は更新の古い順に消す。
4. 保存済みの位置がある録画を開いたとき、EPGStation フロントエンドは保存位置の 3 秒前から再生する。recorded direct は `<video>` と音声要素（要求 6）の URL に Media Fragments の `#t=<seconds>` を付け、その位置から読み込ませる。metadata を読んでから seek すると、iOS は先頭の映像を読み込んで表示してから読み直すため、続きからの再生が遅れる。`#t` に従わない browser のため、metadata の読み込み後に `<video>` の位置が開始位置から 1 秒を超えて離れていれば seek する。recorded streaming は stream を `ss=<seconds>` 付きで開始する。
5. 4 で途中から再生したとき、player の上端に再生を始めた位置と `最初から再生` button を表示する。button は先頭へ seek する。表示は、button を押したとき、または再生が始まって 8 秒たったときに消す。
6. 保存する内容は video file ID、recorded ID、再生位置、総尺、更新時刻、再生画面の path とし、番組名は含めない。`localStorage` が使えない場合と保存内容が壊れている場合は、保存済みの位置が無いものとして扱い、再生を妨げない。
7. 続きを見られる録画の Dashboard での表示は `frontend-dashboard` の要求 1 の 11 に従う。

### 要求 8: 再生中の画質の切り替え

**目的:** ユーザーとして、全画面のまま、再生画面の中から画質を変えたい。

#### 受け入れ条件

1. live（HLS、M2TS-LL、WebM、MP4）と recorded streaming の再生中、その再生方式の画質（server の設定 `streamConfig` の名前の一覧）が 2 つ以上あるとき、EPGStation フロントエンドは bottom control の fullscreen button の前に歯車の `設定` button を表示する。音声要素で再生している間（要求 6）も、`音の遅れ`（7）のために表示する。recorded direct は画質を持たないため、音声要素で再生している間だけ表示する。
2. `設定` button を押すと、player の中に設定の一覧を開き、`画質` と現在の画質名（画質が 2 つ以上あるとき）、`音の遅れ` と現在の値（音声要素で再生している間）を表示する。`画質` を選ぶと画質の一覧に替わり、現在の画質に印（`aria-checked="true"`）を付ける。一覧は player の中に描画し、fullscreen（container fullscreen と CSS の非 native fallback のどちらでも）の間も表示する。一覧の外を押したとき、`Escape`、`設定` button をもう一度押したときに閉じる。一覧が開いている間は controls を自動で隠さない。
3. 別の画質を選ぶと（6 の場合を除く）、一覧を閉じ、同じ channel または録画と再生方式のまま、選んだ画質（`mode`）の route へ履歴を増やさずに移り、stream を開き直す。player は作り直さず、fullscreen の状態を保つ。現在の画質を選んだときは一覧を閉じるだけとする。
4. recorded streaming では、切り替える直前の再生位置から新しい画質を再生する。要求 7 の保存位置と 3 秒の巻き戻しは使わず、`最初から再生` も表示しない。
5. 選んだ画質は、次に stream 選択 dialog を開いたときの初期値として保存する（live は `OnAirSelectStreamSetting`、recorded は `RecordedSelectStreamSetting` の `type` と `mode`）。
6. live HLS と recorded HLS を hls.js で再生していて、playlist が映像の大きさの異なる画質を 2 つ以上持つとき（server の設定の `自動`）、`画質` の一覧は `自動` と playlist の各画質（映像の高さの高い順に `1080p` のように表す）とし、server の設定の画質名の代わりに使う。画質を選ぶと、一覧を閉じ、stream を開き直さずに hls.js の画質をその画質に固定し、読み込み済みの部分を捨てて今の再生位置からその画質で読み直す。録画の fragment は約 8.5 秒あり、再生中の fragment が終わるのを待つと切り替わりが遅れるためである。`自動` を選ぶと固定をやめ、次に読む fragment から回線の速さで選ぶ（要求 3 の 15）。route、5 の保存する画質、再生位置は変えない。変換をやり直さないため、再生位置が戻らず、音声要素（要求 6）もそのまま鳴り続ける。読み込み直す間は `<video>` だけが止まるため、画質を固定したときは、ずれの補正を始め直す（要求 6 の 4）。hls.js は選んだ画質の fragment の再生が始まる（hls.js の `FRAG_CHANGED`）まで読み込み済みの部分を再生し、その間に `<video>` だけが data 待ちで止まることがある。音声要素が鳴り続けるとその分だけ音がずれ、合わせ直すと切り替えが遅れるため、選んでから `FRAG_CHANGED` まで（最長 15 秒）の間に `<video>` が再生できる状態でなくなったら、音声要素を一時停止し、`<video>` が再生できる状態に戻ったら再生する。`<video>` は一時停止しない。8 秒たっても戻らないとき、user が一時停止または seek したとき、page が hidden になったときは、待たずに音声要素の扱いを元に戻す。`自動` を選んだときは読み込み済みの部分を捨てないため、この扱いをしない。`自動` の間に hls.js が画質を替え、別の画質の fragment の再生が始まったとき（`FRAG_CHANGED`）も、ずれの補正を始め直す（要求 6 の 4 の画質の切り替えと同じ）。iOS は映像の大きさが替わるところで映像を止めることがあり、その分だけ音がずれるためである。
7. `音の遅れ` を選ぶと、`なし`、`0.1秒`、`0.2秒`、`0.3秒`、`0.4秒` の一覧に替わり、現在の値に印を付ける。値を選ぶと一覧を閉じ、要求 6 の 13 の秒数として保存する。

### 要求 9: 再生中の解像度の表示

**目的:** ユーザーとして、回線の速さに合わせて画質が変わる再生で、今どの解像度で見ているかを知りたい。

#### 受け入れ条件

1. live と録画（recorded direct と recorded streaming）の再生中、`<video>` が映像の大きさを持っている間、EPGStation フロントエンドは player の左上に、映像の高さを `<高さ>p`（例: `1080p`、`720p`、`480p`）で表示する。映像の大きさが分からない間（高さが 0）は表示しない。
2. 映像の大きさが変わったとき（hls.js や iOS の HLS が画質を切り替えたとき、stream を開き直したとき）、表示を新しい高さに替える。
3. 表示は controls の表示・非表示にかかわらず出し続け、fullscreen（container fullscreen と CSS の非 native fallback のどちらでも）の間も player の中に表示する。表示は player の操作を妨げない（pointer の event を受けない）。
4. recorded HLS と live HLS を音声要素で鳴らしている間（要求 6）は、解像度の後に、音声要素と `<video>` の位置の差（音声要素 − `<video>`、`<video>` の時刻の秒、符号付きで小数 2 桁。例: `+0.35s`）、ずれの補正の状態（seek の後の無音は `無音`、画質の切り替えで音声要素だけを止めている間は `音声停止`、`<video>` を一時停止して合わせている間は `映像停止`、`<video>` の速度を上げている間は `映像加速`）、`<video>` と音声要素の `readyState`（例: `v4/a4`）、`currentTime` と画面に出ている映像の位置の差（例: `表示遅れ0.18s`）を、250ms ごとに読み直して表示する。live では、音声要素と `<video>` の時刻の差（要求 6 の 5、例: `時刻差12.30s`）も表示する。実機でのずれの原因を調べるためである。表示した内容は 5 秒ごとに `GET /streams?isHalfWidth=<setting>&syncdiag=<表示>` に付けて server へ送り、server の access log から読めるようにする。live では、送る内容の後に、時刻の差がどこから来るかを調べる値を足す（画面には出さない）。`<video>` と音声要素それぞれの、時刻 0 に当たる日時（UTC の時刻、ミリ秒まで）、`currentTime` と読み込み済みの範囲の終わり（秒、小数 3 桁）、再生中の fragment の番号と開始位置、音声要素の `seekable` の範囲である（例: `v起点00:31:00.186 a起点00:31:00.000 v712.300/716.700 a712.600/716.000 v断片356@712.712 a範囲0.000-716.000`）。
