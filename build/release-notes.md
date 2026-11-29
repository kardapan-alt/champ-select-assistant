## Wersja 0.6.48

- **Zestaw przedmiotów mieści się w sklepie.** Rząd w zestawie ma najwyżej 5 przedmiotów. Przy 6 kolumna sklepu w wyższych rozdzielczościach (np. 2560×1440) przesuwała cały zestaw w lewo i ucinała tytuły bloków oraz pierwszy przedmiot w rzędzie. Dłuższy build przechodzi do bloku „Build cd.” tuż pod spodem.
- **Wybór augmentu przy dłuższym czytaniu kart.** Gdy trzymasz kursor nad kartami, gra zmienia ich wygląd i asystent tracił ramki. Oferta „znikała” co kilka sekund, odznaki migały, a wybór mógł się nie zapisać. Teraz trzy rozpoznane tytuły w tych samych miejscach wystarczą, żeby oferta, odznaki i zapis kliknięcia zostały.
- **Odznaki nie dotykają kart.** Cała odznaka kończy się nad ramką karty.
- **Nowe augmenty bez czekania na aktualizację.** Po połączeniu z klientem LoL asystent doczytuje bieżącą listę kart Mayhem i ich nazwy w języku klienta. Karty z nowego patcha są rozpoznawane od razu. Nowa karta bez sprawdzonej reguły dostaje odznakę „—”.
- **Pewniejszy odczyt nazw kart.** Jedna pomylona przez OCR litera w długiej nazwie (np. „Tkwlsz Tu ze Mną”) nie blokuje już rozpoznania. Asystent nie zgaduje krótkich nazw ani takich, które są podobne do kilku kart.
- **Odznaki także przy dwóch odczytanych kartach.** Gdy trzecia karta jest nieczytelna, nad nią pojawia się „?”, a nad dwiema pozostałymi ich ocena.
- **Jedno antyleczenie w buildzie.** Asystent nie proponuje już dwóch przedmiotów z antyleczeniem naraz, np. Chempunk Chainsword i Thornmail.

Wersja z instalatora pobiera wydanie w tle. Po meczu wybierz „Uruchom ponownie”, gdy aktualizacja będzie gotowa.
