@bug:158 @url:http://127.0.0.1:4791/locale.html
Feature: The browser asks for en-US

  Scenario: navigator.language and Accept-Language
    Then I should see "navigator: en-US"
    And I should see "header: en-US"
