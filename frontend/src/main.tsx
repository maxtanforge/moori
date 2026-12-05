import { initializeLocale } from './i18n/locales';
import { render } from '@solidjs/web';
import './ui/tokens.css';
import './ui/base.css';
import './app/shell.css';
import { App } from './app/App';

void initializeLocale().then(() => render(() => <App />, document.getElementById('root')!));
