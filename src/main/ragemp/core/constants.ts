// Лимиты движка восстановления. Всё, что читается из кэша, — недоверенные данные.

export const HEAD_BYTES = 64 * 1024
/** первые N байт в RmFile.header (hex) */
export const HEADER_HEX_BYTES = 32
/** максимальный размер распакованного файла (защита от decompression bomb) */
export const MAX_DECOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024
/** максимальное отношение распакованного к сжатому */
export const MAX_DECOMPRESS_RATIO = 400
/** файл целиком в память — только до этого размера (распаковка lz4/zstd, разбор JSON) */
export const MAX_IN_MEMORY_BYTES = 512 * 1024 * 1024
/** текстовое превью */
export const TEXT_PREVIEW_BYTES = 256 * 1024
/** окно hex-просмотра за один запрос */
export const MAX_HEX_WINDOW = 64 * 1024
/** поиск строк/байт — максимум просматриваемых байт за запрос */
export const MAX_SEARCH_BYTES = 256 * 1024 * 1024
/** параллельное хэширование */
export const HASH_CONCURRENCY = 4
export const STREAM_CHUNK = 4 * 1024 * 1024
/** запас на диске при выгрузке */
export const DISK_SPACE_MARGIN = 64 * 1024 * 1024
/** глубина рекурсии сканера */
export const MAX_SCAN_DEPTH = 16
/** число записей в пакете инкрементальных результатов */
export const PROGRESS_BATCH = 200
