// Python standard-library modules (3.8 to 3.13, top-level names) and import-name → package-name exceptions.

export const PYTHON_STDLIB = new Set(
  `__future__ _thread abc aifc argparse array ast asynchat asyncio asyncore atexit audioop base64 bdb binascii bisect
builtins bz2 calendar cgi cgitb chunk cmath cmd code codecs codeop collections colorsys compileall concurrent configparser
contextlib contextvars copy copyreg cProfile crypt csv ctypes curses dataclasses datetime dbm decimal difflib dis distutils
doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc
getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib imghdr imp importlib inspect io
ipaddress itertools json keyword lib2to3 linecache locale logging lzma mailbox mailcap marshal math mimetypes mmap
modulefinder msilib msvcrt multiprocessing netrc nis nntplib ntpath numbers opcode operator optparse os ossaudiodev pathlib
pdb pickle pickletools pipes pkgutil platform plistlib poplib posix posixpath pprint profile pstats pty pwd py_compile
pyclbr pydoc pyexpat queue quopri random re readline reprlib resource rlcompleter runpy sched secrets select selectors
shelve shlex shutil signal site smtpd smtplib sndhdr socket socketserver spwd sqlite3 sre_compile sre_constants sre_parse
ssl stat statistics string stringprep struct subprocess sunau symtable sys sysconfig syslog tabnanny tarfile telnetlib
tempfile termios textwrap threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle
turtledemo types typing unicodedata unittest urllib uu uuid venv warnings wave weakref webbrowser winreg winsound wsgiref
xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo _ast _collections_abc _io _socket _ssl _typeshed typing_extensions`
    .split(/\s+/)
    .filter(Boolean),
);
// typing_extensions is not stdlib, but it ships with nearly every environment through mypy/pydantic; treat it as present.

/** Import names whose distribution package has a different name. Values are normalised package names. */
export const PY_IMPORT_TO_PACKAGE: Record<string, string[]> = {
  allauth: ['django-allauth'],
  attr: ['attrs'],
  azure: ['azure-core'],
  bson: ['pymongo'],
  bs4: ['beautifulsoup4'],
  channels: ['channels'],
  compressor: ['django-compressor'],
  corsheaders: ['django-cors-headers'],
  crispy_forms: ['django-crispy-forms'],
  cv2: ['opencv-python', 'opencv-python-headless', 'opencv-contrib-python', 'opencv-contrib-python-headless'],
  crypto: ['pycryptodome', 'pycryptodomex', 'pycrypto'],
  dateutil: ['python-dateutil'],
  debug_toolbar: ['django-debug-toolbar'],
  decouple: ['python-decouple'],
  django_filters: ['django-filter'],
  dj_database_url: ['dj-database-url'],
  dns: ['dnspython'],
  discord: ['discord-py', 'py-cord'],
  docx: ['python-docx'],
  drf_spectacular: ['drf-spectacular'],
  drf_yasg: ['drf-yasg'],
  dotenv: ['python-dotenv'],
  engineio: ['python-engineio'],
  environ: ['django-environ'],
  faiss: ['faiss-cpu', 'faiss-gpu'],
  fitz: ['pymupdf'],
  gi: ['pygobject'],
  git: ['gitpython'],
  googleapiclient: ['google-api-python-client'],
  guardian: ['django-guardian'],
  import_export: ['django-import-export'],
  jose: ['python-jose'],
  jwt: ['pyjwt'],
  kafka: ['kafka-python'],
  ldap: ['python-ldap'],
  magic: ['python-magic'],
  multipart: ['python-multipart'],
  mysqldb: ['mysqlclient'],
  model_utils: ['django-model-utils'],
  mptt: ['django-mptt'],
  nacl: ['pynacl'],
  oauth2_provider: ['django-oauth-toolkit'],
  opengl: ['pyopengl'],
  openssl: ['pyopenssl'],
  phonenumber_field: ['django-phonenumber-field'],
  pil: ['pillow'],
  pkg_resources: ['setuptools'],
  pptx: ['python-pptx'],
  psycopg2: ['psycopg2', 'psycopg2-binary'],
  psycopg: ['psycopg', 'psycopg-binary'],
  ratelimit: ['django-ratelimit', 'ratelimit'],
  rest_framework: ['djangorestframework'],
  rest_framework_simplejwt: ['djangorestframework-simplejwt'],
  reversion: ['django-reversion'],
  serial: ['pyserial'],
  simple_history: ['django-simple-history'],
  sklearn: ['scikit-learn'],
  skimage: ['scikit-image'],
  slugify: ['python-slugify'],
  social_django: ['social-auth-app-django'],
  socketio: ['python-socketio'],
  storages: ['django-storages'],
  taggit: ['django-taggit'],
  telegram: ['python-telegram-bot'],
  usb: ['pyusb'],
  websocket: ['websocket-client'],
  win32api: ['pywin32'],
  win32con: ['pywin32'],
  yaml: ['pyyaml'],
  zmq: ['pyzmq'],
};

/** Import namespaces shared by many distributions (google.cloud.storage → google-cloud-storage). */
/** Packages that always come with another one, and are commonly imported without being listed. */
export const PY_COMES_WITH: Record<string, string[]> = {
  werkzeug: ['flask'],
  jinja2: ['flask', 'fastapi'],
  markupsafe: ['flask', 'jinja2'],
  click: ['flask', 'typer', 'uvicorn'],
  itsdangerous: ['flask'],
  starlette: ['fastapi'],
  anyio: ['fastapi', 'starlette', 'httpx'],
  pydantic: ['fastapi', 'sqlmodel', 'pydantic-settings', 'openai', 'anthropic'],
  sqlalchemy: ['sqlmodel', 'flask-sqlalchemy', 'alembic'],
  botocore: ['boto3'],
  numpy: ['pandas', 'scipy', 'scikit-learn'],
  asgiref: ['django'],
  urllib3: ['requests'],
};
export const PY_NAMESPACE_PREFIXES = new Set(['google', 'azure', 'opentelemetry', 'jaraco', 'backports', 'zope', 'sphinxcontrib']);

export function normalizePyName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}
