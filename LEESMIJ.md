# AR-Bouw v1.0 — structuur, wapening en technieken in AR (Meta Quest 3)

Webapp: er is niets te installeren op de bril. Ze draait in de Quest-browser via WebXR (passthrough-AR).

## Online zetten (GitHub Pages, repo `ar-bouw-5`)
1. Pak `ar-bouw.zip` uit en upload **de inhoud** (index.html, qr.html, js/, projecten/) naar de hoofdmap van de repo › Commit.
2. Na 1–2 min staat de app op `https://leonielaureys.github.io/ar-bouw-5/` (eventueel `?v=…` erachter om de oude kopie te omzeilen).
3. Vaste modellen staan in `projecten/` en worden opgesomd in `projecten/index.json`.

## Werkwijze in een ruimte
1. Kies het project (of **QR scannen**) › **Start AR**.
2. Het menu hangt boven je linkercontroller. Wijs met de rechtercontroller en druk de trekker.
3. Eerste keer: **Kalibreren** (zie hieronder).
4. **Inmeten › Uit ruimte-scan** neemt de echte muren, het plafond, de deur en de ramen over uit de ruimte-instelling van de Quest.
5. **Plaatsen**: duid echte stopcontacten, schakelaar, lavabo, schacht enz. aan. Die gelden als *bevestigd*, en de app trekt de leidingen er volgens de regels naartoe.
6. **QR-bladen printen** (vanop de online versie!) › blad ophangen › **Kalibreren › QR registreren** (kruisje L, dan R).
   Volgende keer: QR scannen › Start AR › L en R aantikken. Of: **Bewaar positie** (persistent anchor).

## Vaste modellen
Onder **Database** staan vijf kaartjes. Twee daarvan zijn het Ufo:

- **Ufo – volledig gebouw** (`ufo-volledig.ifc`, 1259 elementen): parking -2 tot en met daken en serre,
  413 wanden, 235 lokalen, 170 kolommen, 153 balken, 72 vloeren, 13 trappen. Opgebouwd uit de
  plattegronden 27.21.080–140, de bekistingsplannen S3 en S4 en de gevels. De afgewerkte vloer van de
  foyer (+23,04) staat op je voeten.
- **Ufo – foyer (detail)** (`ufo-foyer.ifc`, 369 elementen, 0,4 MB): alleen de foyer, met de schuine
  aulaplaat, de tribunetrap naar niveau -1 en de plaat +1 met cassettevelden. Twintig keer lichter dan
  het volledige gebouw, dus vlotter op de Quest.

**Wapening in het Ufo-model.** Zes kolomkooien op niveau -2, exact van W5 (2007, schaal 1/20): type C en
D met 30 Ø28, type I met 36 Ø32, beugels Ø12 om de 150 mm, BE 500S, dekking 50 mm. Ze zijn uit het
vorige Ufo-model overgezet met een starre draaiing van 7,034° en een verschuiving van (−9,43; −18,28) m;
de zes kolommen vallen samen tot op 0,6 cm. Alle overige wapening ontbreekt nog: de bladen W1–W84 zijn
wel geïnventariseerd (zie de fiche).

## Vaste lokalen
Het VR-lokaal (110.037A) toont de **IFC-uitsnede uit het gebouwmodel**: de echte wanden, de vloer- en
dakplaat, de 4 kolommen 30/30 van de zaagtandgevel met hun kooi, gevelbalk B.5 met de wapening van
OB73, de 4 ramen en de ene deur van plan 2010. De opgebouwde structuur en wapening worden dan
verborgen; de technieken (elektriciteit, water, afvoer, verwarming, ventilatie) blijven uit de
generator komen, want die staan niet op de plannen. Het model wordt uitgelijnd op de IfcSpace, dus
het valt exact samen met het grondplan van het lokaal.

Uit de foto's van het lokaal (16/11/2026) kwamen er dingen bij die niet op plan staan: de band
**bovenlichten** in de oostwand met zicht op de proefhal (als echte opening in de wand), 12
**LED-panelen 60×60** in een raster van 4 × 3, een **rookmelder** en drie **radiatoren tegen het dichte vlak van de zaagtand** (niet onder het hoge raam) en drie
**regenwaterafvoeren** in de hoeken van de traveeën. De vrije hoogte onder het verlaagd plafond was niet betrouwbaar te meten op
foto; die staat in `vr-lokaal-magnel.json` onder `nogOpTeMeten`.

## AR of VR
Twee knoppen op de balk:

- **Start AR** — het model ligt over je echte omgeving. Daarvoor moet je het uitlijnen (zie hieronder)
  en sta je best in het gebouw zelf.
- **Start VR** — het model staat in een lege ruimte, met een donkere vloer eronder. Uitlijnen hoeft
  niet: je begint midden in het model, op de hoofdvloer. Rechtsboven in het paneel lees je op welke
  hoogte je zit ten opzichte van de startvloer.

De besturing in VR is dezelfde als in de VR-viewer starter, zodat je niet twee bedieningen moet leren:

| | |
|---|---|
| linkerstick vooruit duwen | mikken met een boog; **loslaten = springen** (teleport) |
| linkerstick, bij joystick-bewegen | wandelen in de richting waarin je kijkt |
| rechterstick links/rechts | draaien, in stappen van 30° of 45°, of vloeiend |
| rechterstick voor/achter | omhoog en omlaag, als Zweven aan staat |
| linkertrekker ingedrukt | 2,5 × sneller |

Onder **Menu › Comfort** staan dezelfde drie voorinstellingen als in de viewer:

- **Comfortabel** — teleport, draaien in stappen van 30°, sterk tunnelzicht, niet zweven
- **Gemiddeld** — wandelen met de joystick, stappen van 30°, licht tunnelzicht
- **Ervaren** — wandelen, vloeiend draaien, geen tunnelzicht, zweven aan

Elk onderdeel kan je ook apart omzetten. Word je misselijk, neem dan Comfortabel: springen in plaats
van wandelen en stapsgewijs draaien scheelt het meest, en het tunnelzicht knijpt het beeld dicht
zolang je beweegt. De keuze wordt bewaard onder dezelfde sleutel als de VR-viewer (`ponte-comfort`),
dus je stelt ze één keer in per bril. Buiten de teleport blijf je vanzelf op de vloer staan: de app
kijkt recht naar beneden en trekt je hoogte zacht naar het vlak onder je.

Alle modi werken in allebei, behalve wat de echte kamer nodig heeft: de ruimte-scan en het uitlijnen op
hoeken of QR hebben in VR geen betekenis en staan daar uit. Zet je in VR toch *Bijstellen* aan in
Kalibreren, dan verplaatsen de sticks weer het model in plaats van jezelf.

## Kalibreren — twee stappen
**Kalibreren** is een eigen knop in het bedieningspaneel. De knoppen staan in twee rijen, in de volgorde waarin je ze gebruikt.

**Stap 1 — grof uitlijnen** (kies één van de vier):
| knop | wanneer |
|---|---|
| **1 · Scan uitlijnen** | je hebt de ruimte met de Quest gescand; de app legt het model op de muren van de scan (snelst, één druk) |
| **1 · 2 hoeken** | geen scan: wijs vloerhoek 1 en vloerhoek 2 aan volgens het plannetje |
| **1 · QR-kruisjes** | QR-blad opgehangen: tik kruisje L en kruisje R aan |
| **1 · Deur aanwijzen** | wijs de echte deur aan; de app draait het model naar de deur op plan |

**Stap 2 — handmatig bijstellen met de joysticks.** Na stap 1 springt **2 · Bijstellen** vanzelf op AAN (groen).
- linker joystick: het model **verschuiven** (voor/achter, links/rechts)
- rechter joystick: **draaien** (links/rechts) en de **hoogte** regelen (voor/achter)
- **Stap: fijn / grof** — grof gaat vier keer sneller, fijn voor de laatste centimeters
- rechtsboven in het paneel lees je af hoeveel je verschoven bent t.o.v. stap 1: `Δ 12 cm · +1,4° · +3 cm`
- **Terug naar stap 1** zet het model terug zoals de scan of de hoeken het zetten
- **Vastleggen ✓** bewaart de stand als persistent anchor; de bijgestelde stand wordt dan de nieuwe nulstand

Zet **2 · Bijstellen** op uit als je niet wil dat de joysticks het model verplaatsen terwijl je rondloopt.

## Modi
Verkennen · Kalibreren · Inmeten · Plaatsen · Snede · Meten (boorcheck + meetlint) · Notities · Bouwfasen · Presentatie

## Volle lijn = volgens plan · gestreept = aanname
- **Volle lijn, „✔ VOLGENS WAPENINGSPLAN &lt;blad&gt;"**: exact overgenomen van een wapeningsplan
  (staven, diameters, lengtes, beugelafstanden, staalkwaliteit). Er wordt niets herrekend.
  Voor het VR-lokaal: OB75 (kolommen 30/30 en 40/60), OB73 (balk B.6), OB76 (oplegging prefab vloer),
  staal BE 40 (TOR 40) / beugels BE 22 (A37).
- **Gestreept, „⚠ AANNAME"**: berekend omdat er geen plan voor bestaat. Gebruik dit nooit om te boren.
  Grondslag: EN 1990/1991/1992 (+ANB) voor de vloeren en de betonwanden, EC6/EC5 voor metselwerk en hout,
  het AREI voor elektriciteit, EN 12056-2 voor de afvoer, NBN D 50-001 voor ventilatie en het KB Basisnormen voor brand.
In het rapport staat per onderdeel of het van een plan komt (met bladnummer) of een aanname is;
onderaan staat uitdrukkelijk wat níét op de plannen staat.

Een plan meegeven in een eigen project: `"wapeningPlan"` in de ruimte (per kolomtype/balk de staven
en beugels, met `"bron": "<blad>"`), `"wapeningOntbreekt"` voor wat niet op de plannen staat,
en `"fyk"`/`"qk"`/`"vloerBekend"` in `"gebouw"` voor de gegevens die uit de plannen komen.

## Projecten toevoegen
- `projecten/*.json` + vermelden in `projecten/index.json` (vaste modellen). Een gebouw als IFC: zet `"ifc": "bestand.ifc"` in de JSON en het IFC-bestand in `projecten/`.
- **Exporteer project** in de app levert zo'n JSON op, inclusief inmeting, QR-bladen en notities.
