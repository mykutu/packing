# 3B Paketleme — Konteyner Yerleşim Optimizasyonu

Sürüm: **2026.12.24.23.07**

Kutu, silindir veya boru konteyner içine kutu, silindir, küre, koni ve boru parçalar yerleştirir. Türkçe arayüz, bağımlılıksız WebGL 3B görünümü, parça başına dönüş ve kütle ayarı, yerleşim planı, CSV ve JSON aktarımı içerir. Ölçüler **mm**, kütleler **kg/adet** cinsindendir.

## Başlatma

GitHub üzerinden **Code → Download ZIP** ile indirip arşivi açın veya depoyu klonlayın:

```sh
git clone https://github.com/mykutu/packing.git
cd packing
```

Mac'te `Baslat.command` dosyasına çift tıklayın. Node.js varsa yerel sunucu ve tarayıcı açılır. Terminalden:

```sh
node serve.mjs --open
```

Adres: http://127.0.0.1:8091. Sunucu yalnızca bu bilgisayardan erişilir; yalnızca uygulama dosyalarını sunar.

Sunucu olmadan `index.html` de modern bir tarayıcıda açılabilir. **`styles.css`, `packing-core.js`, `view3d.js` ve `app.js` aynı klasörde kalmalıdır.** İnternet veya paket kurulumu gerekmez. Kayıtlar tarayıcı ve adres bazındadır: `localhost`, `127.0.0.1` ve doğrudan dosya açılışı farklı kayıt alanları kullanabilir. Taşımak için JSON dışa/içe aktarımını kullanın.

## Kullanım

1. Konteyneri ve parçaları girin. Adedi 0 olan parça hesaba katılmaz.
2. Hedefi, arama süresini, gerekiyorsa **alttan destek** oranını ve **parçalar arası boşluğu** (mm) seçin.
3. **Yerleştir**'e basın (Ctrl/⌘+Enter). Bulunan en iyi yerleşim arama sürerken gösterilir; **Durdur** (Esc) o ana kadarki en iyiyi bırakır.
4. Parçaya tuvalde veya planda tıklayarak konumunu görün. **Yükleme adımı** yerleşimi alttan üste oynatır, **Kesit yüksekliği** içini açar.
5. **CSV indir** konumları verir (noktalı virgül ayırıcı, ondalık virgül). **JSON kaydet** projeyi yedekler.

Hesaplamayı etkileyen her değişiklik eski sonucu temizler; ad ve renk değişikliği temizlemez. **Geri al** (Ctrl/⌘+Z) son 100 değişikliği kapsar.

## Hedefler

Öncelikler sırayla karşılaştırılır; büyük bir hacim farkı parça sayısı önceliğini bozamaz.

| Hedef | Öncelik sırası |
|---|---|
| En az kullanılan hacim (Z) — varsayılan | parça sayısı → kullanılan hacim → ağırlık merkezi |
| En yüksek doluluk | yerleşen hacim → parça sayısı → yığın yüksekliği |
| En çok parça | parça sayısı → yerleşen hacim → yığın yüksekliği |
| En düşük ağırlık merkezi | parça sayısı → ağırlık merkezi → yığın yüksekliği |

Kullanılan hacim = konteyner kesit alanı × yığın yüksekliği (Z yukarıdır). Tüm parçalar yerleştiğinde gösterilen **kuramsal alt sınır**, yığının inemeyeceği yüksekliktir; ulaşılması mümkün olmayabilir.

## Yerleştirme yöntemleri

Yöntem girdilere göre kendiliğinden seçilir.

**Kesin kutu yöntemi** — kutu konteyner ve yalnızca eksen hizalı kutular. Izgara kullanmaz, ölçüleri yuvarlamaz.

**Temas yöntemi** — diğer tüm durumlar. Izgara kullanmaz. Parçaları duvara, birbirine ve boru deliğine gerçek temas noktalarında yanaştırır; oturma yüksekliğini gerçek şekilden hesaplar. Tam ölçüsünde sığan parça sığar: aynı çaptaki borunun içindeki silindir veya silindir kabı dolduran disk gibi. Yatık veya eğik duran borunun içi dolu sayılır.

**Voksel yöntemi** — temas yöntemiyle yarışır, iyi olan sonuç gösterilir. Katıyla kesişebilecek her hücreyi dolu sayar; parçalar çakışmaz ama eğri yüzeylerde yer kaybeder. Buna karşılık temas noktası olmayan konumları da dener. Otomatik çözünürlük, ölçüleri en az yuvarlayan hücreyi seçer.

Süreli aramada her yöntem önce kendi payını kullanır, kalan süre en iyi sonucu verene ayrılır. Serbest dönüş sürekli bir açı araması değildir: örneklenmiş açılar ve konteyner köşegenleri denenir.

**Boşluk** parçalar arasındadır, duvarlara uygulanmaz. Yalnızca voksel yönteminde hücreye yukarı yuvarlanır.

**Alttan destek** her parçanın tabanının en az seçilen oranda zemine veya başka parçaya oturmasını şart koşar ve kendi başına durmayan eğik yönelimleri eler. Boşluk seçiliyse araya takoz konduğu varsayılır. Devrilme, ezilme, yük dayanımı, sürtünme ve parçanın yerine sokulabileceği yol modellenmez.

## Arama

Birkaç hazır sıralamayla başlar; ardından sıra ve yönelim değişiklikleriyle (takas, taşıma, ters çevirme, parça veya tür bazında çevirme) sürer. Azalan olasılıkla kötü adım da kabul edilir, en iyi çözüm daima korunur. Aynı dizi iki kez denenmez; komşuluk tükenince rastgele yeni bir noktadan devam edilir.

Süreli aramada işlemci çekirdeğine göre en çok 4 Web Worker farklı tohumlarla paralel çalışır. Süreye bağlı olduğu için sonuç bilgisayardan bilgisayara değişebilir. **Kapalı — tek geçiş** her zaman aynı sonucu verir; yüzlerce eğri veya eğik parçada 10 saniyeyi aşabilir. Küresel optimum garantisi yoktur.

Sınırlar: 200 parça türü, toplam 2000 adet, 4 milyon ızgara hücresi, 16 milyon maske hücresi.

## Kütle ve ağırlık merkezi

**kg/adet** isteğe bağlıdır; boşsa 1 kg/L yoğunluk varsayılır ve sonuçta belirtilir. Koninin merkezi tabandan yüksekliğin dörtte birindedir ve dönüşle taşınır. X ve Y kayması konteyner eksenine göredir.

## Kayıt ve doğrulama

Proje tarayıcıda saklanır. Açılan JSON tümüyle doğrulanır (en fazla 1 MB); geçersiz dosya mevcut projeyi değiştirmez. Eski sürüm dosyaları açılır: "1 voksel boşluk" seçeneği hücre boyutu kadar mm boşluğa çevrilir. Kullanıcı metinleri HTML veya tablo formülü olarak yorumlanmaz.

## Dosyalar

| Dosya | Görev |
|---|---|
| `index.html`, `styles.css` | Sayfa yapısı ve görünüm |
| `app.js` | Durum, geri alma, girdiler, worker yönetimi, sonuçlar |
| `view3d.js` | WebGL görünümü, kamera, parça seçimi |
| `packing-core.js` | Geometri, üç yerleştirici, arama, proje modeli; tarayıcıdan bağımsız |
| `serve.mjs`, `Baslat.command` | Yerel sunucu ve Mac başlatıcısı |
| `tests/` | Motor ve sunucu testleri |

Betikler ES modülü değildir; `index.html` sunucusuz da (`file://`) açılabilsin diye sırayla yüklenir.

```sh
node --test tests/*
```

Testler; bağımsız ayırıcı eksen yöntemiyle kutu çakışmalarını, beş şeklin örneklenen noktalarının maske kapsamını, eğri konteynerleri, tam ölçüsünde sığan eğri yükleri, yüzey noktası örneklemesiyle çakışma ve taşmayı, rastgele yüklerde açıklık ve destek şartını, alt sınırı, arama davranışını, eski dosya dönüşümünü ve sunucuyu kapsar.
