// Domaines bloqués (le domaine ET tous ses sous-domaines). Liste volontairement prudente
// pour ne pas casser les sites : régies pub, pixels de suivi, analytics intrusifs, pop-unders.
const BLOCKED_DOMAINS = new Set(`
doubleclick.net googlesyndication.com googleadservices.com googletagservices.com adservice.google.com
google-analytics.com 2mdn.net adnxs.com adsrvr.org criteo.com criteo.net taboola.com outbrain.com
scorecardresearch.com quantserve.com quantcount.com moatads.com pubmatic.com rubiconproject.com
openx.net casalemedia.com amazon-adsystem.com advertising.com adform.net smartadserver.com zedo.com
yieldmo.com media.net bidswitch.net contextweb.com lijit.com sharethrough.com teads.tv tremorhub.com
spotxchange.com spotx.tv springserve.com 33across.com indexww.com mathtag.com bluekai.com demdex.net
krxd.net everesttech.net hotjar.com hotjar.io crazyegg.com mouseflow.com luckyorange.com
ads-twitter.com analytics.twitter.com ads.linkedin.com px.ads.linkedin.com analytics.tiktok.com
ads.tiktok.com adsymptotic.com pippio.com rlcdn.com tapad.com turn.com ads.yahoo.com adtech.de
bat.bing.com clarity.ms revcontent.com mgid.com adskeeper.com popads.net popcash.net propellerads.com
exoclick.com exosrv.com juicyads.com trafficjunky.net adsterra.com clickadu.com onclickads.net
hilltopads.net adcash.com ad-maven.com admaven.com smaato.net inmobi.com applovin.com ironsrc.com
chartboost.com vungle.com adcolony.com mopub.com tapjoy.com flurry.com adroll.com perfectaudience.com
an.yandex.ru mc.yandex.ru adform.com serving-sys.com sizmek.com flashtalking.com
undertone.com conversantmedia.com advertising.amazon.com bounceexchange.com
omtrdc.net 2o7.net demandbase.com chartbeat.com chartbeat.net parsely.com
adsafeprotected.com doubleverify.com integralads.com imrworldwide.com nr-data.net
carbonads.net buysellads.com adblade.com content.ad
nativeads.com stackadapt.com gumgum.com triplelift.com kargo.com sovrn.com sonobi.com
connatix.com primis.tech vidoomy.com richaudience.com adkernel.com unrulymedia.com
bidr.io eyeota.net agkn.com exelator.com liadm.com id5-sync.com 3lift.com smartclip.net cxense.com
permutive.com ml314.com adsco.re yieldlab.net ay.delivery onetag-sys.com lkqd.net bttrack.com
mookie1.com owneriq.net rfihub.com rfihub.net fullstory.com heapanalytics.com segment.io
mixpanel.com amplitude.com alb.reddit.com events.reddit.com an.facebook.com pixel.facebook.com
px.srvcs.tumblr.com adnxs-simple.com tynt.com addthis.com sharethis.com disqusads.com
`.split(/\s+/).filter(Boolean));

module.exports = { BLOCKED_DOMAINS };
