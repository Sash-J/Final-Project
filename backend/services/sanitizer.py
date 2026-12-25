import re

# Strip dangerous script protocols while safely preserving legitimate base64 image data URIs
DANGEROUS_PROTOCOLS = re.compile(
    r'(?i)\b(?:javascript|vbscript|data:(?!image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,)):?'
)
# Elements removed together with their content. Each pair of patterns strips what
# open + r'[^>]*>[\s\S]*?' + close would, via _strip_elements (see there for why).
_DANGEROUS_NAMES = r'(?:iframe|object|embed|applet|meta|link|style)'
SCRIPT_OPEN = re.compile(r'(?i)<\s*script')
SCRIPT_CLOSE = re.compile(r'(?i)<\s*/\s*script\s*>')
DANGEROUS_OPEN = re.compile(r'(?i)<\s*' + _DANGEROUS_NAMES)
DANGEROUS_CLOSE = re.compile(r'(?i)<\s*/\s*' + _DANGEROUS_NAMES + r'\s*>')
EVENT_HANDLERS = re.compile(r'(?i)\bon\w+\s*=\s*(?:\'[^\']*\'|"[^"]*"|[^\s>]+)')
HTML_TAGS = re.compile(r'<[^>]*>')
PASSWORD_KEY_REGEX = re.compile(
    r'(?i)(password|current_password|new_password|confirm_password|pwd|token|secret|signature)'
)
IMAGE_KEY_REGEX = re.compile(r'(?i)(image|photo|avatar|logo|cover|picture|poster|icon)')
SAFE_DATA_IMAGE_REGEX = re.compile(
    r'^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$'
)


def _strip_elements(text, open_re, close_re):
    """Remove <tag ...>...</tag> spans, giving the same result as
    re.sub(open + r'[^>]*>[\\s\\S]*?' + close, '', text) in linear time.

    That regex is quadratic on unclosed tags: it retries every opening tag
    and scans to the end of the input each time. But once one opening tag has
    no '>' or no closing tag after it, no later one can match either, so this
    loop stops at the first failure.
    """
    out = []
    pos = 0
    while True:
        opened = open_re.search(text, pos)
        if not opened:
            break
        gt = text.find('>', opened.end())
        if gt < 0:
            break
        closed = close_re.search(text, gt + 1)
        if not closed:
            break
        out.append(text[pos:opened.start()])
        pos = closed.end()
    if not out:
        return text
    out.append(text[pos:])
    return ''.join(out)


def _strip_tags(text):
    """re.sub(r'<[^>]*>', '', text) in linear time: a '<' after the last '>'
    can never match, and retrying each of those made the regex quadratic."""
    end = text.rfind('>') + 1
    if not end:
        return text
    return HTML_TAGS.sub('', text[:end]) + text[end:]


def sanitize_string(val):
    """
    Cleans a string by stripping null bytes, dangerous script/protocol tags,
    and HTML markup, while trimming outer whitespace.
    """
    if not isinstance(val, str):
        return val

    # Preserve valid base64 image data URIs intact
    if SAFE_DATA_IMAGE_REGEX.match(val.strip()):
        return val.strip()

    # Strip null bytes
    clean = val.replace('\x00', '')
    # Strip dangerous protocols and script execution vectors
    clean = DANGEROUS_PROTOCOLS.sub('', clean)
    clean = _strip_elements(clean, SCRIPT_OPEN, SCRIPT_CLOSE)
    clean = _strip_elements(clean, DANGEROUS_OPEN, DANGEROUS_CLOSE)
    clean = EVENT_HANDLERS.sub('', clean)
    # Strip remaining HTML tags
    clean = _strip_tags(clean)

    return clean.strip()


def sanitize_data(data):
    """
    Recursively traverses dictionaries, lists, and primitives,
    sanitizing all string values except sensitive credential fields (passwords)
    and valid image payloads (data URIs or URLs).
    """
    if data is None:
        return None

    if isinstance(data, str):
        return sanitize_string(data)

    if isinstance(data, list):
        return [sanitize_data(item) for item in data]

    if isinstance(data, dict):
        sanitized = {}
        for key, val in data.items():
            if isinstance(key, str):
                if PASSWORD_KEY_REGEX.search(key):
                    # Preserve password fields unmodified
                    sanitized[key] = val
                    continue
                if IMAGE_KEY_REGEX.search(key) and isinstance(val, str):
                    val_str = val.strip()
                    # Preserve safe image data URIs or standard web URLs
                    if SAFE_DATA_IMAGE_REGEX.match(val_str) or val_str.startswith(('http://', 'https://', '/')):
                        sanitized[key] = val_str
                        continue
            sanitized[key] = sanitize_data(val)
        return sanitized

    return data
