import { describe, expect, it } from 'vitest';
import {
  displayFieldLabel,
  pluralLabelEs,
  singularLabelEs,
  englishSingularLabel,
  englishPluralLabel,
} from '../entityLabels';

describe('entityLabels', () => {
  // --- field-level helpers ---

  it('translates the auto label of a retired order field', () => {
    expect(displayFieldLabel({ apiName: 'productId', label: 'Product' })).toBe('Producto');
    expect(displayFieldLabel({ apiName: 'qty', label: 'qty' })).toBe('Cantidad');
  });

  it('keeps the schema label of every other field, renamed standard ones included', () => {
    expect(displayFieldLabel({ apiName: 'familyId', label: 'Familia' })).toBe('Familia');
    expect(displayFieldLabel({ apiName: 'priceCents', label: 'Precio' })).toBe('Precio');
    expect(displayFieldLabel({ apiName: 'customThing__c', label: 'Mi campo' })).toBe('Mi campo');
    expect(displayFieldLabel({ apiName: 'qty', label: 'Unidades' })).toBe('Unidades');
  });

  // --- object-level helpers (metadata-driven) ---

  describe('singularLabelEs', () => {
    it('derives from apiName when no schema is provided', () => {
      expect(singularLabelEs('Application')).toBe('application');
    });

    it('uses schema.label when provided', () => {
      expect(singularLabelEs('Application', { label: 'MiEtiqueta' })).toBe(
        'miEtiqueta',
      );
    });

    it('lowercases the first character', () => {
      expect(singularLabelEs('Application')).toBe('application');
    });

    it('derives Spanish singular from pluralLabel when label is auto English', () => {
      expect(
        singularLabelEs('Order', {
          label: 'Order',
          pluralLabel: 'Pedidos',
        }),
      ).toBe('pedido');
    });

    it('derives Spanish singular from pluralLabel when label is missing', () => {
      expect(singularLabelEs('Order', { pluralLabel: 'Pedidos' })).toBe('pedido');
    });
  });

  describe('pluralLabelEs', () => {
    it('uses schema.pluralLabel when provided', () => {
      expect(pluralLabelEs('SomeObject', { pluralLabel: 'MisEtiquetas' })).toBe(
        'MisEtiquetas',
      );
    });

    it('applies Spanish -s rule for vowel-ending words', () => {
      expect(pluralLabelEs('casa')).toBe('Casas');
      expect(pluralLabelEs('Producto')).toBe('Productos');
    });

    it('applies Spanish -es rule for consonant-ending words', () => {
      expect(pluralLabelEs('papel')).toBe('Papeles');
    });

    it('derives singular from schema.label when pluralLabel is absent', () => {
      expect(pluralLabelEs('ignored', { label: 'Casa' })).toBe('Casas');
    });
  });

  describe('englishSingularLabel', () => {
    it('derives from apiName when no schema is provided', () => {
      expect(englishSingularLabel('someObject')).toBe('Some Object');
    });

    it('uses schema.label when provided', () => {
      expect(englishSingularLabel('someObject', { label: 'My Label' })).toBe(
        'My Label',
      );
    });
  });

  describe('englishPluralLabel', () => {
    it('uses schema.pluralLabel when provided', () => {
      expect(englishPluralLabel('someObject', { pluralLabel: 'My Labels' })).toBe(
        'My Labels',
      );
    });

    it('applies English -s rule', () => {
      expect(englishPluralLabel('customer')).toBe('Customers');
    });

    it('applies English -es rule for sibilant endings', () => {
      expect(englishPluralLabel('box')).toBe('Boxes');
      expect(englishPluralLabel('class')).toBe('Classes');
    });

    it('applies English -ies rule for consonant+y', () => {
      expect(englishPluralLabel('city')).toBe('Cities');
    });

    it('derives singular from schema.label when pluralLabel is absent', () => {
      expect(englishPluralLabel('ignored', { label: 'Box' })).toBe('Boxes');
    });
  });
});
