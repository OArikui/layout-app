import './styles.css';
import { mountApp } from './app';
import { createHost } from './host';

mountApp(document, createHost());
