/*global systemDictionary:true */
'use strict';

// Translations for every label actually shown in admin/index_m.html (see the "translate" gulp
// task and lib/tools.js for the tooling this was generated with). Keep this in sync whenever a
// label in index_m.html changes or a new one is added - ioBroker falls back to the English
// (source) text for any key missing here, so a stale/incomplete dictionary fails silently
// rather than with an error.
systemDictionary = {
    'TCP Server IP': {
        'en': 'TCP Server IP',
        'de': 'TCP-Server-IP',
        'ru': 'IP-адрес TCP-сервера',
        'pt': 'IP do servidor TCP',
        'nl': 'TCP-server-IP',
        'fr': 'Adresse IP du serveur TCP',
        'it': 'IP del server TCP',
        'es': 'IP del servidor TCP',
        'pl': 'Adres IP serwera TCP',
        'zh-cn': 'TCP 服务器 IP'
    },
    'TCP Server Port': {
        'en': 'TCP Server Port',
        'de': 'TCP-Server-Port',
        'ru': 'Порт TCP-сервера',
        'pt': 'Porta do servidor TCP',
        'nl': 'TCP-serverpoort',
        'fr': 'Port du serveur TCP',
        'it': 'Porta del server TCP',
        'es': 'Puerto del servidor TCP',
        'pl': 'Port serwera TCP',
        'zh-cn': 'TCP 服务器端口'
    },
    'Poll interval for sensor, status and error data [s]': {
        'en': 'Poll interval for sensor, status and error data [s]',
        'de': 'Abfrageintervall für Sensor-, Status- und Fehlerdaten [s]',
        'ru': 'Интервал опроса данных датчиков, статуса и ошибок [с]',
        'pt': 'Intervalo de consulta para dados de sensores, status e erros [s]',
        'nl': 'Pollinterval voor sensor-, status- en foutgegevens [s]',
        'fr': "Intervalle d'interrogation pour les données de capteurs, d'état et d'erreurs [s]",
        'it': 'Intervallo di polling per dati di sensori, stato ed errori [s]',
        'es': 'Intervalo de consulta para datos de sensores, estado y errores [s]',
        'pl': 'Interwał odpytywania danych czujników, stanu i błędów [s]',
        'zh-cn': '传感器、状态和错误数据的轮询间隔 [秒]'
    },
    'Reconnect interval after connection got lost or could not be established [s]': {
        'en': 'Reconnect interval after connection got lost or could not be established [s]',
        'de': 'Wiederverbindungsintervall, nachdem die Verbindung verloren ging oder nicht hergestellt werden konnte [s]',
        'ru': 'Интервал повторного подключения после потери соединения или невозможности его установить [с]',
        'pt': 'Intervalo de reconexão após a conexão ser perdida ou não puder ser estabelecida [s]',
        'nl': 'Herverbindingsinterval nadat de verbinding verloren is gegaan of niet tot stand kon worden gebracht [s]',
        'fr': "Intervalle de reconnexion après la perte de connexion ou l'échec de son établissement [s]",
        'it': 'Intervallo di riconnessione dopo che la connessione è stata persa o non è stato possibile stabilirla [s]',
        'es': 'Intervalo de reconexión tras perder la conexión o no poder establecerla [s]',
        'pl': 'Interwał ponownego łączenia po utracie połączenia lub gdy nie udało się go nawiązać [s]',
        'zh-cn': '连接丢失或无法建立后的重新连接间隔 [秒]'
    },
    'Custom data blocks directory (absolute path, optional - one JSON file per firmware version, overrides the matching built-in definition; leave empty to only use the built-in definitions)': {
        'en': 'Custom data blocks directory (absolute path, optional - one JSON file per firmware version, overrides the matching built-in definition; leave empty to only use the built-in definitions)',
        'de': 'Eigenes Datenblock-Verzeichnis (absoluter Pfad, optional - eine JSON-Datei pro Firmware-Version, ersetzt die passende eingebaute Definition; leer lassen, um nur die eingebauten Definitionen zu verwenden)',
        'ru': 'Каталог пользовательских блоков данных (абсолютный путь, необязательно - один JSON-файл на версию прошивки, заменяет соответствующее встроенное определение; оставьте пустым, чтобы использовать только встроенные определения)',
        'pt': 'Diretório de blocos de dados personalizados (caminho absoluto, opcional - um arquivo JSON por versão de firmware, substitui a definição integrada correspondente; deixe em branco para usar apenas as definições integradas)',
        'nl': 'Map met aangepaste datablokken (absoluut pad, optioneel - één JSON-bestand per firmwareversie, vervangt de bijbehorende ingebouwde definitie; laat leeg om alleen de ingebouwde definities te gebruiken)',
        'fr': "Répertoire de blocs de données personnalisés (chemin absolu, facultatif - un fichier JSON par version de firmware, remplace la définition intégrée correspondante ; laissez vide pour n'utiliser que les définitions intégrées)",
        'it': 'Directory dei blocchi dati personalizzati (percorso assoluto, opzionale - un file JSON per versione firmware, sostituisce la definizione integrata corrispondente; lasciare vuoto per usare solo le definizioni integrate)',
        'es': 'Directorio de bloques de datos personalizados (ruta absoluta, opcional - un archivo JSON por versión de firmware, sustituye a la definición integrada correspondiente; déjelo vacío para usar solo las definiciones integradas)',
        'pl': 'Katalog niestandardowych bloków danych (ścieżka bezwzględna, opcjonalnie - jeden plik JSON na wersję firmware, zastępuje odpowiednią wbudowaną definicję; pozostaw puste, aby używać tylko wbudowanych definicji)',
        'zh-cn': '自定义数据块目录(绝对路径,可选 - 每个固件版本一个 JSON 文件,替换对应的内置定义;留空则仅使用内置定义)'
    },
    'Scan data blocks': {
        'en': 'Scan data blocks',
        'de': 'Datenblöcke scannen',
        'ru': 'Сканировать блоки данных',
        'pt': 'Verificar blocos de dados',
        'nl': 'Datablokken scannen',
        'fr': 'Analyser les blocs de données',
        'it': 'Scansiona blocchi dati',
        'es': 'Escanear bloques de datos',
        'pl': 'Skanuj bloki danych',
        'zh-cn': '扫描数据块'
    },
    'Probes a range of data block ids against the connected control and offers the raw results as a downloadable HTML report - useful to investigate an unsupported or incompletely-supported firmware. If a known firmware is currently being polled, this pauses that polling (and any pending write) until the scan finishes, then resumes automatically.': {
        'en': 'Probes a range of data block ids against the connected control and offers the raw results as a downloadable HTML report - useful to investigate an unsupported or incompletely-supported firmware. If a known firmware is currently being polled, this pauses that polling (and any pending write) until the scan finishes, then resumes automatically.',
        'de': 'Fragt einen Bereich von Datenblock-IDs bei der angeschlossenen Steuerung ab und stellt die Rohergebnisse als herunterladbaren HTML-Bericht bereit - nützlich, um eine nicht oder nur unvollständig unterstützte Firmware zu untersuchen. Falls gerade eine bekannte Firmware abgefragt wird, pausiert dies die Abfrage (und ein eventuell anstehendes Schreiben), bis der Scan abgeschlossen ist, und setzt danach automatisch fort.',
        'ru': 'Опрашивает диапазон идентификаторов блоков данных у подключенного контроллера и предоставляет необработанные результаты в виде загружаемого HTML-отчета - полезно для изучения неподдерживаемой или не полностью поддерживаемой прошивки. Если в данный момент опрашивается известная прошивка, этот опрос (и любая ожидающая запись) приостанавливается до завершения сканирования, а затем автоматически возобновляется.',
        'pt': 'Consulta um intervalo de ids de blocos de dados no controle conectado e disponibiliza os resultados brutos como um relatório HTML para download - útil para investigar um firmware não suportado ou parcialmente suportado. Se um firmware conhecido estiver sendo consultado no momento, isso pausa essa consulta (e qualquer gravação pendente) até que a varredura termine, retomando automaticamente em seguida.',
        'nl': 'Peilt een reeks datablok-id\'s bij de aangesloten regeling en biedt de ruwe resultaten als een downloadbaar HTML-rapport - nuttig om een niet of onvolledig ondersteunde firmware te onderzoeken. Als momenteel een bekende firmware wordt gepolld, wordt dat pollen (en een eventueel wachtende schrijfactie) gepauzeerd tot de scan klaar is en daarna automatisch hervat.',
        'fr': "Interroge une plage d'identifiants de blocs de données auprès du régulateur connecté et propose les résultats bruts sous forme de rapport HTML téléchargeable - utile pour étudier un micrologiciel non pris en charge ou partiellement pris en charge. Si un micrologiciel connu est en cours d'interrogation, cela met cette interrogation (ainsi qu'une écriture en attente) en pause jusqu'à la fin du scan, puis reprend automatiquement.",
        'it': 'Interroga un intervallo di id di blocchi dati sul controllo collegato e offre i risultati grezzi come report HTML scaricabile - utile per indagare un firmware non supportato o supportato solo parzialmente. Se è attualmente in corso il polling di un firmware noto, questo mette in pausa tale polling (ed eventuali scritture in sospeso) fino al termine della scansione, per poi riprendere automaticamente.',
        'es': 'Consulta un rango de ids de bloques de datos en el control conectado y ofrece los resultados en bruto como un informe HTML descargable - útil para investigar un firmware no compatible o parcialmente compatible. Si actualmente se está consultando un firmware conocido, esto pausa esa consulta (y cualquier escritura pendiente) hasta que termine el escaneo, y luego se reanuda automáticamente.',
        'pl': 'Odpytuje zakres identyfikatorów bloków danych w podłączonym sterowniku i udostępnia surowe wyniki jako raport HTML do pobrania - przydatne do badania nieobsługiwanego lub częściowo obsługiwanego oprogramowania układowego. Jeśli aktualnie odpytywane jest znane oprogramowanie układowe, odpytywanie to (oraz ewentualny oczekujący zapis) jest wstrzymywane do zakończenia skanowania, a następnie automatycznie wznawiane.',
        'zh-cn': '对连接的控制器探测一段数据块 ID 范围,并将原始结果提供为可下载的 HTML 报告 - 有助于调查尚不支持或支持不完整的固件。如果当前正在轮询某个已知固件,此操作会暂停该轮询(以及任何待处理的写入),直到扫描完成后自动恢复。'
    },
    'From block (hex)': {
        'en': 'From block (hex)',
        'de': 'Von Block (hex)',
        'ru': 'От блока (hex)',
        'pt': 'Do bloco (hex)',
        'nl': 'Van blok (hex)',
        'fr': 'Du bloc (hex)',
        'it': 'Dal blocco (hex)',
        'es': 'Desde el bloque (hex)',
        'pl': 'Od bloku (hex)',
        'zh-cn': '起始块 (十六进制)'
    },
    'To block (hex)': {
        'en': 'To block (hex)',
        'de': 'Bis Block (hex)',
        'ru': 'До блока (hex)',
        'pt': 'Até o bloco (hex)',
        'nl': 'Tot blok (hex)',
        'fr': 'Au bloc (hex)',
        'it': 'Al blocco (hex)',
        'es': 'Hasta el bloque (hex)',
        'pl': 'Do bloku (hex)',
        'zh-cn': '结束块 (十六进制)'
    },
    'Start scan': {
        'en': 'Start scan',
        'de': 'Scan starten',
        'ru': 'Начать сканирование',
        'pt': 'Iniciar varredura',
        'nl': 'Scan starten',
        'fr': "Démarrer l'analyse",
        'it': 'Avvia scansione',
        'es': 'Iniciar escaneo',
        'pl': 'Rozpocznij skanowanie',
        'zh-cn': '开始扫描'
    },
    'Scanning... this can take a while and, for an actively polled firmware, pauses normal polling and writing until it finishes.': {
        'en': 'Scanning... this can take a while and, for an actively polled firmware, pauses normal polling and writing until it finishes.',
        'de': 'Scan läuft... das kann etwas dauern; bei einer aktiv abgefragten Firmware wird das normale Abfragen und Schreiben bis zum Abschluss pausiert.',
        'ru': 'Сканирование... это может занять некоторое время; для активно опрашиваемой прошивки обычный опрос и запись приостанавливаются до завершения.',
        'pt': 'Verificando... isso pode levar um tempo; para um firmware sendo consultado ativamente, a consulta e a gravação normais são pausadas até terminar.',
        'nl': 'Bezig met scannen... dit kan even duren; bij een actief gepollde firmware worden normaal pollen en schrijven gepauzeerd tot het klaar is.',
        'fr': "Analyse en cours... cela peut prendre un certain temps ; pour un micrologiciel activement interrogé, l'interrogation et l'écriture normales sont mises en pause jusqu'à la fin.",
        'it': 'Scansione in corso... può richiedere del tempo; per un firmware sottoposto a polling attivo, il normale polling e la scrittura vengono messi in pausa fino al termine.',
        'es': 'Escaneando... esto puede tardar un poco; para un firmware que se está consultando activamente, la consulta y escritura normales se pausan hasta que termine.',
        'pl': 'Skanowanie... może to chwilę potrwać; w przypadku aktywnie odpytywanego oprogramowania układowego normalne odpytywanie i zapis są wstrzymywane do zakończenia.',
        'zh-cn': '正在扫描...这可能需要一些时间;对于正在被轮询的固件,正常的轮询和写入会暂停,直到扫描完成。'
    },
    'Scanning block ': {
        'en': 'Scanning block ',
        'de': 'Scanne Block ',
        'ru': 'Сканирование блока ',
        'pt': 'Verificando bloco ',
        'nl': 'Blok scannen ',
        'fr': 'Analyse du bloc ',
        'it': 'Scansione blocco ',
        'es': 'Escaneando bloque ',
        'pl': 'Skanowanie bloku ',
        'zh-cn': '正在扫描块 '
    },
    'invalid block range': {
        'en': 'invalid block range',
        'de': 'ungültiger Blockbereich',
        'ru': 'недопустимый диапазон блоков',
        'pt': 'intervalo de blocos inválido',
        'nl': 'ongeldig blokbereik',
        'fr': 'plage de blocs invalide',
        'it': 'intervallo di blocchi non valido',
        'es': 'rango de bloques inválido',
        'pl': 'nieprawidłowy zakres bloków',
        'zh-cn': '无效的块范围'
    },
    'Scan failed: ': {
        'en': 'Scan failed: ',
        'de': 'Scan fehlgeschlagen: ',
        'ru': 'Сбой сканирования: ',
        'pt': 'Falha na varredura: ',
        'nl': 'Scan mislukt: ',
        'fr': "Échec de l'analyse : ",
        'it': 'Scansione non riuscita: ',
        'es': 'Error en el escaneo: ',
        'pl': 'Skanowanie nie powiodło się: ',
        'zh-cn': '扫描失败: '
    },
    'unknown error': {
        'en': 'unknown error',
        'de': 'unbekannter Fehler',
        'ru': 'неизвестная ошибка',
        'pt': 'erro desconhecido',
        'nl': 'onbekende fout',
        'fr': 'erreur inconnue',
        'it': 'errore sconosciuto',
        'es': 'error desconocido',
        'pl': 'nieznany błąd',
        'zh-cn': '未知错误'
    },
    'Scan complete: ': {
        'en': 'Scan complete: ',
        'de': 'Scan abgeschlossen: ',
        'ru': 'Сканирование завершено: ',
        'pt': 'Varredura concluída: ',
        'nl': 'Scan voltooid: ',
        'fr': 'Analyse terminée : ',
        'it': 'Scansione completata: ',
        'es': 'Escaneo completo: ',
        'pl': 'Skanowanie zakończone: ',
        'zh-cn': '扫描完成: '
    },
    'blocks, ': {
        'en': 'blocks, ',
        'de': 'Blöcke, ',
        'ru': 'блоков, ',
        'pt': 'blocos, ',
        'nl': 'blokken, ',
        'fr': 'blocs, ',
        'it': 'blocchi, ',
        'es': 'bloques, ',
        'pl': 'bloków, ',
        'zh-cn': '个块,'
    },
    'answered. Downloading report...': {
        'en': 'answered. Downloading report...',
        'de': 'geantwortet. Bericht wird heruntergeladen...',
        'ru': 'ответили. Загрузка отчёта...',
        'pt': 'responderam. Baixando relatório...',
        'nl': 'gereageerd. Rapport wordt gedownload...',
        'fr': 'ont répondu. Téléchargement du rapport...',
        'it': 'hanno risposto. Download del report in corso...',
        'es': 'respondieron. Descargando informe...',
        'pl': 'odpowiedziało. Pobieranie raportu...',
        'zh-cn': '个已应答。正在下载报告...'
    }
};
